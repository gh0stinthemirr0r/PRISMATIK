fn main() {
    // Direct Cargo checks can run before the CLI stages desktop resources.
    std::fs::create_dir_all("target/terminal").expect("terminal staging directory");
    tauri_build::build()
}
