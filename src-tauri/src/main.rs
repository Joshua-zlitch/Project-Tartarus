// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::sync::{Arc, Mutex};
use tauri::Manager;
use tauri_plugin_shell::process::CommandChild;
use tauri_plugin_shell::ShellExt;

struct SidecarState(Arc<Mutex<Option<CommandChild>>>);

fn main() {
    let sidecar_holder: Arc<Mutex<Option<CommandChild>>> = Arc::new(Mutex::new(None));
    let sidecar_for_setup = Arc::clone(&sidecar_holder);

    tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .manage(SidecarState(Arc::clone(&sidecar_holder)))
        .setup(move |app| {
            // Auto-spawn the compiled PyInstaller FastAPI + WebSocket sidecar ("binaries/tartarus-backend")
            match app.shell().sidecar("binaries/tartarus-backend") {
                Ok(sidecar_cmd) => match sidecar_cmd.spawn() {
                    Ok((_rx, child)) => {
                        if let Ok(mut guard) = sidecar_for_setup.lock() {
                            *guard = Some(child);
                        }
                    }
                    Err(err) => {
                        eprintln!(
                            "[Project Tartarus] Failed to spawn tartarus-backend sidecar: {}",
                            err
                        );
                    }
                },
                Err(err) => {
                    eprintln!(
                        "[Project Tartarus] Sidecar binary 'binaries/tartarus-backend' not found: {}",
                        err
                    );
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let state = window.state::<SidecarState>();
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building Project Tartarus Tauri application")
        .run(move |app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app_handle.state::<SidecarState>();
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(child) = guard.take() {
                        let _ = child.kill();
                    }
                }
            }
        });
}
