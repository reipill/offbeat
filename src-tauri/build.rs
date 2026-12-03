fn main() {
    // Rebuild the Windows resources (exe icon) when the icons change.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::build()
}
