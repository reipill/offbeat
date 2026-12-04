//! The synced data, as a set of records whose fields merge on their own.
//!
//! Every field remembers who wrote it last (`o`, the device), that device's change counter
//! (`s`), and a clock (`t`). When two devices disagree, the newer clock wins, so merging is
//! order-independent and doing it twice changes nothing.
//!
//! Each device also keeps a "version vector": for every device, the highest change counter it
//! has seen from it. Two devices compare vectors and send each other only the fields the other
//! hasn't seen. That keeps syncs small.
//!
//! Fields whose name starts with `!` only ever go from false to true (removals that must stick,
//! like a device being removed from the group).
//!
//! Record keys:
//!   pl:<playlist>            a playlist (name, Spotify link, folder, banner, ...)
//!   pe:<playlist>|<track>    a song in a playlist (position, ignored, ...)
//!   fd:<folder>              a sidebar folder
//!   tr:<track>               a song's info (what Spotify/YouTube says, user edits, rating)
//!   mb:<device>              a device in the group
//!   ev:<device>:<n>          a stretch of listening on one device (never changes once written)
//!   bs:<device>:<year>       a device's listening from before it joined (written once)
//!   tm:<track>               song details for listening stats
//!   hd:<device>              that device's listening history is hidden everywhere

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub type VersionVector = BTreeMap<String, u64>;
pub type Record = BTreeMap<String, Field>;
pub type Records = BTreeMap<String, Record>;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Field {
    /// The value.
    pub v: Value,
    /// Device that wrote it.
    pub o: String,
    /// That device's change counter for this write.
    pub s: u64,
    /// Clock (milliseconds, never goes backwards on a device).
    pub t: u64,
}

impl Field {
    /// Newer clock wins; ties go to the larger device id, then counter (all devices agree).
    fn beats(&self, other: &Field) -> bool {
        (self.t, &self.o, self.s) > (other.t, &other.o, other.s)
    }
}

/// Limits for data coming from another device.
pub const MAX_KEY_LEN: usize = 300;
pub const MAX_FIELD_NAME_LEN: usize = 32;
pub const MAX_VALUE_BYTES: usize = 64 * 1024;
/// Listening from before a device joined is one bigger value per year.
pub const MAX_BASELINE_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_RECORDS_PER_DELTA: usize = 2_000_000;

#[derive(Debug, Default, Serialize, Deserialize, Clone)]
pub struct State {
    /// This device.
    pub me: String,
    /// This device's change counter.
    pub seq: u64,
    /// This device's clock.
    pub clock: u64,
    pub vv: VersionVector,
    pub records: Records,
    /// What each other device had right after the last successful sync with it.
    #[serde(default)]
    pub peer_vv: BTreeMap<String, VersionVector>,
    /// Counter for listening records.
    #[serde(default)]
    pub events: u64,
    /// The last library snapshot the app sent (to tell what the user changed since).
    #[serde(default)]
    pub last_projection: BTreeMap<String, BTreeMap<String, Value>>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum MergeError {
    Invalid(String),
}

impl std::fmt::Display for MergeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            MergeError::Invalid(s) => write!(f, "invalid sync data: {s}"),
        }
    }
}

pub fn is_device_id(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

fn is_monotonic(field: &str) -> bool {
    field.starts_with('!')
}

impl State {
    pub fn new(me: String) -> Self {
        State { me, ..Default::default() }
    }

    fn tick(&mut self, now_ms: u64) -> u64 {
        self.clock = now_ms.max(self.clock + 1);
        self.clock
    }

    pub fn get(&self, key: &str, field: &str) -> Option<&Value> {
        self.records.get(key)?.get(field).map(|f| &f.v)
    }

    /// Writes a field as a local change. Returns false when it already had that value.
    pub fn set(&mut self, key: &str, field: &str, value: Value, now_ms: u64) -> bool {
        if let Some(cur) = self.records.get(key).and_then(|r| r.get(field)) {
            if cur.v == value {
                return false;
            }
            // A removal that must stick can't be undone.
            if is_monotonic(field) && cur.v == Value::Bool(true) {
                return false;
            }
        }
        let t = self.tick(now_ms);
        self.seq += 1;
        let s = self.seq;
        self.vv.insert(self.me.clone(), s);
        let f = Field { v: value, o: self.me.clone(), s, t };
        self.records.entry(key.to_string()).or_default().insert(field.to_string(), f);
        true
    }

    /// Everything the other device hasn't seen yet, going by its version vector.
    pub fn delta_for(&self, theirs: &VersionVector) -> Records {
        let mut out = Records::new();
        for (key, rec) in &self.records {
            for (name, f) in rec {
                if f.s > theirs.get(&f.o).copied().unwrap_or(0) {
                    out.entry(key.clone()).or_default().insert(name.clone(), f.clone());
                }
            }
        }
        out
    }

    /// True when the other device is missing something we have.
    pub fn has_news_for(&self, theirs: &VersionVector) -> bool {
        self.vv.iter().any(|(o, s)| *s > theirs.get(o).copied().unwrap_or(0))
    }

    /// Checks data from another device before anything is applied.
    pub fn validate(delta: &Records, their_vv: &VersionVector) -> Result<(), MergeError> {
        let bad = |s: String| Err(MergeError::Invalid(s));
        if delta.len() > MAX_RECORDS_PER_DELTA {
            return bad("too many records".into());
        }
        for (o, _) in their_vv {
            if !is_device_id(o) {
                return bad("bad device id in version vector".into());
            }
        }
        for (key, rec) in delta {
            if key.is_empty() || key.len() > MAX_KEY_LEN || key.chars().any(|c| c.is_control()) {
                return bad("bad record key".into());
            }
            let kind = key.split(':').next().unwrap_or("");
            if !matches!(kind, "pl" | "pe" | "fd" | "tr" | "mb" | "ev" | "bs" | "tm" | "hd") {
                return bad(format!("unknown record kind {kind}"));
            }
            for (name, f) in rec {
                if name.is_empty() || name.len() > MAX_FIELD_NAME_LEN {
                    return bad("bad field name".into());
                }
                if !is_device_id(&f.o) {
                    return bad("bad field author".into());
                }
                // A field can't claim a change the sender says it hasn't seen.
                if f.s == 0 || f.s > their_vv.get(&f.o).copied().unwrap_or(0) {
                    return bad("field newer than sender's version".into());
                }
                let limit = if kind == "bs" { MAX_BASELINE_BYTES } else { MAX_VALUE_BYTES };
                let size = serde_json::to_vec(&f.v).map(|v| v.len()).unwrap_or(usize::MAX);
                if size > limit {
                    return bad(format!("value too large in {kind}"));
                }
                if is_monotonic(name) && !f.v.is_boolean() {
                    return bad("bad flag".into());
                }
            }
        }
        Ok(())
    }

    /// Applies another device's changes. Returns the keys whose values changed.
    /// Call `validate` first; nothing here can fail half-way.
    pub fn merge(&mut self, delta: Records, their_vv: &VersionVector) -> BTreeSet<String> {
        let mut changed = BTreeSet::new();
        let mut max_t = 0;
        for (key, rec) in delta {
            for (name, incoming) in rec {
                max_t = max_t.max(incoming.t);
                let slot = self.records.entry(key.clone()).or_default();
                let take = match slot.get(&name) {
                    None => true,
                    Some(cur) if is_monotonic(&name) => {
                        // true sticks; between equal values keep the usual winner.
                        let cur_true = cur.v == Value::Bool(true);
                        let in_true = incoming.v == Value::Bool(true);
                        (in_true && !cur_true) || (in_true == cur_true && incoming.beats(cur))
                    }
                    Some(cur) => incoming.beats(cur),
                };
                if take {
                    let value_changed = slot.get(&name).map(|c| c.v != incoming.v).unwrap_or(true);
                    slot.insert(name, incoming);
                    if value_changed {
                        changed.insert(key.clone());
                    }
                }
            }
        }
        // Later local edits must sort after what we just saw.
        self.clock = self.clock.max(max_t);
        for (o, s) in their_vv {
            let e = self.vv.entry(o.clone()).or_insert(0);
            *e = (*e).max(*s);
        }
        changed
    }

    /// After a full two-way sync, both sides have everything either had.
    pub fn record_peer(&mut self, peer: &str, their_vv: &VersionVector) {
        let mut v = self.vv.clone();
        for (o, s) in their_vv {
            let e = v.entry(o.clone()).or_insert(0);
            *e = (*e).max(*s);
        }
        self.peer_vv.insert(peer.to_string(), v);
    }

    pub fn is_deleted(&self, key: &str) -> bool {
        self.get(key, "del") == Some(&Value::Bool(true))
    }

    // ---------------------------------------------------------------- group

    /// Devices in the group (not removed), including this one if it was added.
    pub fn members(&self) -> Vec<String> {
        self.records
            .iter()
            .filter_map(|(k, r)| {
                let id = k.strip_prefix("mb:")?;
                let removed = r.get("!rm").map(|f| f.v == Value::Bool(true)).unwrap_or(false);
                (!removed && is_device_id(id)).then(|| id.to_string())
            })
            .collect()
    }

    pub fn is_member(&self, id: &str) -> bool {
        let key = format!("mb:{id}");
        self.records.contains_key(&key) && self.get(&key, "!rm") != Some(&Value::Bool(true))
    }

    pub fn was_removed(&self, id: &str) -> bool {
        self.get(&format!("mb:{id}"), "!rm") == Some(&Value::Bool(true))
    }

    pub fn other_members(&self) -> Vec<String> {
        self.members().into_iter().filter(|m| *m != self.me).collect()
    }

    // ---------------------------------------------------------------- library snapshot

    /// Applies the app's current library snapshot. Only what changed since the previous
    /// snapshot is written, so a snapshot taken before the app caught up with another device
    /// can't undo that device's changes. Records the app dropped get `del: true`.
    ///
    /// `skip` holds record-key prefixes the app keeps off sync (opted-out playlists): they are
    /// neither written nor deleted.
    pub fn apply_projection(
        &mut self,
        next: BTreeMap<String, BTreeMap<String, Value>>,
        skip: &[String],
        now_ms: u64,
    ) -> usize {
        let skipped = |k: &str| skip.iter().any(|p| k == p || k.starts_with(&format!("{p}|")));
        let prev = std::mem::take(&mut self.last_projection);
        let mut writes = 0;
        for (key, fields) in &next {
            if skipped(key) {
                continue;
            }
            let before = prev.get(key);
            for (name, v) in fields {
                if before.and_then(|b| b.get(name)) != Some(v) && self.set(key, name, v.clone(), now_ms) {
                    writes += 1;
                }
            }
            // A field the app stopped sending is cleared.
            if let Some(b) = before {
                for name in b.keys() {
                    if !fields.contains_key(name) && self.set(key, name, Value::Null, now_ms) {
                        writes += 1;
                    }
                }
            }
        }
        for key in prev.keys() {
            if !next.contains_key(key) && !skipped(key) && self.set(key, "del", Value::Bool(true), now_ms) {
                writes += 1;
            }
        }
        // Opted-out records are forgotten from the snapshot, so opting back in sends them again.
        self.last_projection = next.into_iter().filter(|(k, _)| !skipped(k)).collect();
        writes
    }

    /// Current values of the library records (playlists, songs, folders, entries).
    pub fn library_view(&self, only: Option<&BTreeSet<String>>) -> BTreeMap<String, BTreeMap<String, Value>> {
        let mut out = BTreeMap::new();
        for (k, r) in &self.records {
            if !(k.starts_with("pl:") || k.starts_with("pe:") || k.starts_with("fd:") || k.starts_with("tr:")) {
                continue;
            }
            if let Some(o) = only {
                if !o.contains(k) {
                    continue;
                }
            }
            out.insert(k.clone(), r.iter().map(|(n, f)| (n.clone(), f.v.clone())).collect());
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn id(c: char) -> String {
        std::iter::repeat(c).take(64).collect()
    }

    /// One full two-way sync between two states.
    fn sync(a: &mut State, b: &mut State) {
        let da = a.delta_for(&b.vv);
        let db = b.delta_for(&a.vv);
        let (va, vb) = (a.vv.clone(), b.vv.clone());
        State::validate(&da, &va).unwrap();
        State::validate(&db, &vb).unwrap();
        b.merge(da, &va);
        a.merge(db, &vb);
        a.record_peer(&b.me.clone(), &vb);
        b.record_peer(&a.me.clone(), &va);
    }

    fn values(s: &State) -> BTreeMap<String, BTreeMap<String, Value>> {
        s.records.iter().map(|(k, r)| (k.clone(), r.iter().map(|(n, f)| (n.clone(), f.v.clone())).collect())).collect()
    }

    #[test]
    fn two_devices_converge() {
        let mut a = State::new(id('a'));
        let mut b = State::new(id('b'));
        a.set("pl:x", "name", json!("Road trip"), 100);
        b.set("pl:x", "name", json!("Roadtrip"), 200);
        b.set("pl:y", "name", json!("Gym"), 50);
        sync(&mut a, &mut b);
        assert_eq!(values(&a), values(&b));
        assert_eq!(a.get("pl:x", "name"), Some(&json!("Roadtrip")));
    }

    #[test]
    fn merging_twice_or_in_any_order_is_the_same() {
        let mut a = State::new(id('a'));
        let mut b = State::new(id('b'));
        let mut c = State::new(id('c'));
        a.set("pl:x", "name", json!("A"), 10);
        b.set("pl:x", "name", json!("B"), 20);
        c.set("pl:x", "name", json!("C"), 15);
        c.set("ev:c:1", "d", json!({"t": "song", "ms": 60000}), 15);
        let (da, db, dc) = (a.delta_for(&Default::default()), b.delta_for(&Default::default()), c.delta_for(&Default::default()));
        let mut x = State::new(id('d'));
        x.merge(da.clone(), &a.vv);
        x.merge(db.clone(), &b.vv);
        x.merge(dc.clone(), &c.vv);
        let mut y = State::new(id('d'));
        y.merge(dc.clone(), &c.vv);
        y.merge(dc.clone(), &c.vv); // twice
        y.merge(da.clone(), &a.vv);
        y.merge(db.clone(), &b.vv);
        y.merge(da, &a.vv); // again
        assert_eq!(values(&x), values(&y));
        assert_eq!(x.get("pl:x", "name"), Some(&json!("B")));
    }

    #[test]
    fn three_devices_relay_without_duplicates() {
        let mut a = State::new(id('a'));
        let mut b = State::new(id('b'));
        let mut c = State::new(id('c'));
        a.set("ev:a:1", "d", json!({"ms": 1000}), 1);
        sync(&mut a, &mut b);
        sync(&mut b, &mut c); // a's listening reaches c through b
        sync(&mut a, &mut c); // and directly: nothing new
        let evs: Vec<_> = c.records.keys().filter(|k| k.starts_with("ev:")).collect();
        assert_eq!(evs.len(), 1);
        assert_eq!(values(&a), values(&c));
        // Nothing left to send anywhere.
        assert!(!a.has_news_for(&c.vv) && !c.has_news_for(&a.vv) && !b.has_news_for(&c.vv));
    }

    #[test]
    fn delta_only_holds_what_is_new() {
        let mut a = State::new(id('a'));
        let mut b = State::new(id('b'));
        for i in 0..50 {
            a.set(&format!("tr:{i}"), "src", json!({"title": i}), i);
        }
        sync(&mut a, &mut b);
        a.set("tr:7", "rt", json!(5), 1000);
        let d = a.delta_for(&b.vv);
        assert_eq!(d.len(), 1);
        assert_eq!(d["tr:7"].len(), 1);
        assert!(b.delta_for(&a.vv).is_empty());
    }

    #[test]
    fn removal_sticks() {
        let mut a = State::new(id('a'));
        let mut b = State::new(id('b'));
        a.set(&format!("mb:{}", id('c')), "name", json!("Laptop"), 1);
        sync(&mut a, &mut b);
        b.set(&format!("mb:{}", id('c')), "!rm", json!(true), 5);
        // a later "un-remove" with a newer clock must not win
        let forged = Records::from([(
            format!("mb:{}", id('c')),
            Record::from([("!rm".to_string(), Field { v: json!(false), o: id('c'), s: 1, t: 999 })]),
        )]);
        sync(&mut a, &mut b);
        a.merge(forged, &VersionVector::from([(id('c'), 1)]));
        assert!(a.was_removed(&id('c')));
        assert!(!a.set(&format!("mb:{}", id('c')), "!rm", json!(false), 1000));
    }

    #[test]
    fn rejects_bad_input() {
        let ok_vv = VersionVector::from([(id('a'), 3)]);
        let rec = |key: &str, f: Field| Records::from([(key.to_string(), Record::from([("x".to_string(), f)]))]);
        let f = |o: String, s| Field { v: json!(1), o, s, t: 1 };
        assert!(State::validate(&rec("pl:1", f(id('a'), 4)), &ok_vv).is_err()); // beyond vv
        assert!(State::validate(&rec("pl:1", f("nothex".into(), 1)), &ok_vv).is_err());
        assert!(State::validate(&rec("zz:1", f(id('a'), 1)), &ok_vv).is_err());
        let big = Field { v: json!("x".repeat(MAX_VALUE_BYTES + 1)), o: id('a'), s: 1, t: 1 };
        assert!(State::validate(&rec("pl:1", big), &ok_vv).is_err());
        assert!(State::validate(&rec("pl:1", f(id('a'), 1)), &ok_vv).is_ok());
    }

    #[test]
    fn stale_snapshot_does_not_undo_remote_changes() {
        let mut a = State::new(id('a'));
        let mut b = State::new(id('b'));
        let snap = |name: &str| BTreeMap::from([("pl:x".to_string(), BTreeMap::from([("name".to_string(), json!(name)), ("del".to_string(), json!(false))]))]);
        a.apply_projection(snap("Old"), &[], 1);
        sync(&mut a, &mut b);
        b.set("pl:x", "name", json!("New"), 10);
        sync(&mut a, &mut b);
        // a's app hasn't shown "New" yet and sends its old snapshot again: nothing changes.
        assert_eq!(a.apply_projection(snap("Old"), &[], 20), 0);
        assert_eq!(a.get("pl:x", "name"), Some(&json!("New")));
        // Once it caught up, sending the new name is a no-op too.
        assert_eq!(a.apply_projection(snap("New"), &[], 30), 0);
        // A real edit goes through.
        assert_eq!(a.apply_projection(snap("Newer"), &[], 40), 1);
    }

    #[test]
    fn dropping_a_record_deletes_it_but_opt_out_does_not() {
        let mut a = State::new(id('a'));
        let rec = |k: &str| (k.to_string(), BTreeMap::from([("del".to_string(), json!(false))]));
        a.apply_projection(BTreeMap::from([rec("pl:x"), rec("pe:x|s1"), rec("pl:y")]), &[], 1);
        // y opted out, x deleted
        a.apply_projection(BTreeMap::new(), &["pl:y".to_string()], 2);
        assert!(a.is_deleted("pl:x"));
        assert!(a.is_deleted("pe:x|s1"));
        assert!(!a.is_deleted("pl:y"));
        // Opting back in after someone else deleted it brings it back.
        a.set("pl:y", "del", json!(true), 3);
        a.apply_projection(BTreeMap::from([rec("pl:y")]), &[], 4);
        assert!(!a.is_deleted("pl:y"));
    }
}
