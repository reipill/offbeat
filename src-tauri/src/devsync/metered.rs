//! Is this computer on a connection that charges by usage (a phone hotspot, a capped plan)?
//! When it is, internet sync pauses (sync over the local network keeps working).
//! These are local OS queries; they don't use the network.

#[cfg(windows)]
pub fn is_metered() -> bool {
    use windows::Networking::Connectivity::{NetworkCostType, NetworkInformation};
    // WinRT needs the thread initialized; repeated calls are harmless.
    unsafe {
        let _ = windows::Win32::System::WinRT::RoInitialize(windows::Win32::System::WinRT::RO_INIT_MULTITHREADED);
    }
    let check = || -> windows::core::Result<bool> {
        let profile = NetworkInformation::GetInternetConnectionProfile()?;
        let cost = profile.GetConnectionCost()?;
        let kind = cost.NetworkCostType()?;
        Ok(kind == NetworkCostType::Fixed
            || kind == NetworkCostType::Variable
            || cost.Roaming().unwrap_or(false)
            || cost.OverDataLimit().unwrap_or(false)
            || cost.ApproachingDataLimit().unwrap_or(false))
    };
    check().unwrap_or(false)
}

#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Once;

    static METERED: AtomicBool = AtomicBool::new(false);
    static START: Once = Once::new();

    #[link(name = "Network", kind = "framework")]
    extern "C" {
        fn nw_path_monitor_create() -> *mut c_void;
        fn nw_path_monitor_set_queue(monitor: *mut c_void, queue: *mut c_void);
        fn nw_path_monitor_set_update_handler(monitor: *mut c_void, handler: &block2::Block<dyn Fn(*mut c_void)>);
        fn nw_path_monitor_start(monitor: *mut c_void);
        fn nw_path_is_expensive(path: *mut c_void) -> bool;
        fn nw_path_is_constrained(path: *mut c_void) -> bool;
    }
    extern "C" {
        fn dispatch_queue_create(label: *const std::ffi::c_char, attr: *mut c_void) -> *mut c_void;
    }

    /// macOS marks hotspots and Low Data Mode networks as "expensive"/"constrained".
    pub fn is_metered() -> bool {
        START.call_once(|| unsafe {
            let monitor = nw_path_monitor_create();
            if monitor.is_null() {
                return;
            }
            let queue = dispatch_queue_create(c"com.offbeat.netpath".as_ptr(), std::ptr::null_mut());
            nw_path_monitor_set_queue(monitor, queue);
            let handler = block2::RcBlock::new(|path: *mut c_void| {
                let v = unsafe { nw_path_is_expensive(path) || nw_path_is_constrained(path) };
                METERED.store(v, Ordering::Relaxed);
            });
            nw_path_monitor_set_update_handler(monitor, &handler);
            nw_path_monitor_start(monitor);
            // The monitor runs for the life of the app.
            std::mem::forget(handler);
        });
        METERED.load(Ordering::Relaxed)
    }
}

#[cfg(target_os = "macos")]
pub use mac::is_metered;

#[cfg(not(any(windows, target_os = "macos")))]
pub fn is_metered() -> bool {
    false
}
