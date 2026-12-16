fn main() {
    println!("cargo:rerun-if-changed=assets/agentfleets.ico");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        tauri_winres::WindowsResource::new()
            .set_icon("assets/agentfleets.ico")
            .set("ProductName", "AgentFleets Desktop")
            .set("FileDescription", "AgentFleets Desktop")
            .compile()
            .expect("embed the AgentFleets application icon and version");
    }
}
