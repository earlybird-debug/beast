fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&[
            "set_app_icon",
            "reset_app_icon",
            "pick_launcher_target",
            "launch_target",
            "updater_status",
            "updater_check",
            "updater_install",
            "updater_progress",
            "updater_take_completion",
            "updater_restart",
            "scan_installed_games",
            "cancel_game_scan",
        ])),
    )
    .expect("failed to run tauri-build");
}
