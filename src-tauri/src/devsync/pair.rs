//! Pairing two devices with a short code.
//!
//! The device that wants to join (the requester) shows a 6-digit code; the person types it on
//! the device that's already set up (the acceptor). The code never crosses the network: both
//! sides run SPAKE2 with it, which only produces matching keys when the codes match, and an
//! eavesdropper or impostor gets at most one guess per attempt (the acceptor allows 3).
//! Both device ids are mixed in, so the result can't be relayed to a different device.

use hmac::{Hmac, Mac};
use sha2::Sha256;
use spake2::{Ed25519Group, Identity, Password, Spake2};
use tokio::io::{AsyncRead, AsyncWrite};

use super::proto::{recv_msg, send, Msg, ProtoError};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug)]
pub enum PairError {
    WrongCode,
    Proto(ProtoError),
    Cancelled,
    Refused(String),
}

impl std::fmt::Display for PairError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            PairError::WrongCode => write!(f, "The code didn't match."),
            PairError::Proto(e) => write!(f, "{e}"),
            PairError::Cancelled => write!(f, "Pairing was cancelled."),
            PairError::Refused(r) => write!(f, "{r}"),
        }
    }
}

impl From<ProtoError> for PairError {
    fn from(e: ProtoError) -> Self {
        PairError::Proto(e)
    }
}

/// A fresh 6-digit code from the OS random source.
pub fn new_code() -> String {
    use rand::Rng;
    let n: u32 = rand::rngs::OsRng.gen_range(0..1_000_000);
    format!("{n:06}")
}

/// Strips spaces and dashes; only 6 digits are valid.
pub fn normalize_code(input: &str) -> Option<String> {
    let digits: String = input.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
    (digits.len() == 6 && digits.chars().all(|c| c.is_ascii_digit())).then_some(digits)
}

fn mac(key: &[u8], label: &[u8], acceptor: &str, requester: &str) -> Vec<u8> {
    let mut m = HmacSha256::new_from_slice(key).expect("hmac takes any key length");
    m.update(b"offbeat-pair-v1|");
    m.update(label);
    m.update(acceptor.as_bytes());
    m.update(b"|");
    m.update(requester.as_bytes());
    m.finalize().into_bytes().to_vec()
}

fn verify(key: &[u8], label: &[u8], acceptor: &str, requester: &str, got: &[u8]) -> bool {
    let mut m = HmacSha256::new_from_slice(key).expect("hmac takes any key length");
    m.update(b"offbeat-pair-v1|");
    m.update(label);
    m.update(acceptor.as_bytes());
    m.update(b"|");
    m.update(requester.as_bytes());
    m.verify_slice(got).is_ok() // constant-time
}

/// The joining side. `acceptor`/`requester` are the two device ids as authenticated by the
/// encrypted connection (not as claimed by either side).
pub async fn run_requester<R, W>(r: &mut R, w: &mut W, code: &str, acceptor: &str, requester: &str) -> Result<(), PairError>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
{
    let (spake, outbound) = Spake2::<Ed25519Group>::start_b(
        &Password::new(code.as_bytes()),
        &Identity::new(acceptor.as_bytes()),
        &Identity::new(requester.as_bytes()),
    );
    send(w, &Msg::PairKey { msg: outbound }).await?;
    // The acceptor answers once the person typed the code (or gave up).
    let their = match recv_msg(r).await?.0 {
        Msg::PairKey { msg } => msg,
        Msg::PairResult { ok: false, reason } => return Err(PairError::Refused(reason.unwrap_or_else(|| "The other device said no.".into()))),
        _ => return Err(PairError::Proto(ProtoError::Bad("expected a key".into()))),
    };
    let their_mac = match recv_msg(r).await?.0 {
        Msg::PairConfirm { mac } => mac,
        _ => return Err(PairError::Proto(ProtoError::Bad("expected a confirmation".into()))),
    };
    let key = spake.finish(&their).map_err(|_| PairError::WrongCode)?;
    if !verify(&key, b"acceptor", acceptor, requester, &their_mac) {
        let _ = send(w, &Msg::PairResult { ok: false, reason: Some("The code didn't match.".into()) }).await;
        return Err(PairError::WrongCode);
    }
    send(w, &Msg::PairConfirm { mac: mac(&key, b"requester", acceptor, requester) }).await?;
    match recv_msg(r).await?.0 {
        Msg::PairResult { ok: true, .. } => Ok(()),
        Msg::PairResult { ok: false, .. } => Err(PairError::WrongCode),
        _ => Err(PairError::Proto(ProtoError::Bad("expected a result".into()))),
    }
}

/// The side that's already set up. `code` resolves when the person typed the code
/// (None = they declined).
pub async fn run_acceptor<R, W, F>(r: &mut R, w: &mut W, code: F, acceptor: &str, requester: &str) -> Result<(), PairError>
where
    R: AsyncRead + Unpin,
    W: AsyncWrite + Unpin,
    F: std::future::Future<Output = Option<String>>,
{
    let their = match recv_msg(r).await?.0 {
        Msg::PairKey { msg } => msg,
        _ => return Err(PairError::Proto(ProtoError::Bad("expected a key".into()))),
    };
    let Some(code) = code.await else {
        let _ = send(w, &Msg::PairResult { ok: false, reason: Some("The other device declined.".into()) }).await;
        return Err(PairError::Cancelled);
    };
    let (spake, outbound) = Spake2::<Ed25519Group>::start_a(
        &Password::new(code.as_bytes()),
        &Identity::new(acceptor.as_bytes()),
        &Identity::new(requester.as_bytes()),
    );
    send(w, &Msg::PairKey { msg: outbound }).await?;
    let key = match spake.finish(&their) {
        Ok(k) => k,
        Err(_) => {
            let _ = send(w, &Msg::PairResult { ok: false, reason: Some("The code didn't match.".into()) }).await;
            return Err(PairError::WrongCode);
        }
    };
    send(w, &Msg::PairConfirm { mac: mac(&key, b"acceptor", acceptor, requester) }).await?;
    let their_mac = match recv_msg(r).await?.0 {
        Msg::PairConfirm { mac } => mac,
        Msg::PairResult { ok: false, .. } => return Err(PairError::WrongCode),
        _ => return Err(PairError::Proto(ProtoError::Bad("expected a confirmation".into()))),
    };
    if !verify(&key, b"requester", acceptor, requester, &their_mac) {
        let _ = send(w, &Msg::PairResult { ok: false, reason: Some("The code didn't match.".into()) }).await;
        return Err(PairError::WrongCode);
    }
    send(w, &Msg::PairResult { ok: true, reason: None }).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    async fn attempt(requester_code: &str, typed: Option<&str>) -> (Result<(), PairError>, Result<(), PairError>) {
        let (a, b) = tokio::io::duplex(1 << 16);
        let (mut ar, mut aw) = tokio::io::split(a);
        let (mut br, mut bw) = tokio::io::split(b);
        let typed = typed.map(|s| s.to_string());
        let acc = async move { run_acceptor(&mut ar, &mut aw, async move { typed }, "A", "B").await };
        let req = async move { run_requester(&mut br, &mut bw, requester_code, "A", "B").await };
        tokio::join!(acc, req)
    }

    #[tokio::test]
    async fn matching_code_pairs() {
        let (a, b) = attempt("482913", Some("482913")).await;
        assert!(a.is_ok() && b.is_ok(), "{a:?} {b:?}");
    }

    #[tokio::test]
    async fn wrong_code_fails_on_both_sides() {
        let (a, b) = attempt("482913", Some("482914")).await;
        assert!(matches!(a, Err(PairError::WrongCode)));
        assert!(matches!(b, Err(PairError::WrongCode)));
    }

    #[tokio::test]
    async fn declining_tells_the_requester() {
        let (a, b) = attempt("482913", None).await;
        assert!(matches!(a, Err(PairError::Cancelled)));
        assert!(matches!(b, Err(PairError::Refused(_))));
    }

    #[test]
    fn codes() {
        assert_eq!(normalize_code("482 913").as_deref(), Some("482913"));
        assert_eq!(normalize_code("48291"), None);
        assert_eq!(normalize_code("48291a"), None);
        for _ in 0..100 {
            assert!(normalize_code(&new_code()).is_some());
        }
    }
}
