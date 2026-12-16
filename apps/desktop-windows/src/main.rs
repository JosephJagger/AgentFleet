#![cfg_attr(windows, windows_subsystem = "windows")]

#[cfg(windows)]
mod desktop;
#[cfg(any(windows, test))]
mod settings;

#[cfg(windows)]
fn main() {
    desktop::main();
}

#[cfg(not(windows))]
fn main() {
    eprintln!("AgentFleets Desktop requires Windows.");
    std::process::exit(1);
}
