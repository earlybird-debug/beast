; Installer hooks for the per-user hera installer.
; Keep one Start Menu shortcut named "Hera" so Windows Search finds the app.
; The installer runs silently during in-app updates, so this also recreates the
; shortcut when Tauri's own shortcut update steps are skipped.

!macro NSIS_HOOK_POSTINSTALL
  ; Remove the Start Menu shortcut left by the pre-rename install only when it
  ; points at the old beast executable.
  IfFileExists "$SMPROGRAMS\Beast.lnk" 0 hera_install_legacy_shortcut_done
    !insertmacro IsShortcutTarget "$SMPROGRAMS\Beast.lnk" "$LOCALAPPDATA\beast\beast-desktop.exe"
    Pop $ShortcutTargetMatches
    ${If} $ShortcutTargetMatches = 1
      !insertmacro UnpinShortcut "$SMPROGRAMS\Beast.lnk"
      Delete "$SMPROGRAMS\Beast.lnk"
    ${EndIf}
  hera_install_legacy_shortcut_done:
  Delete "$SMPROGRAMS\Hera.lnk"
  CreateShortcut "$SMPROGRAMS\Hera.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\Hera.lnk"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    IfFileExists "$SMPROGRAMS\Hera.lnk" 0 hera_uninstall_shortcut_done
      !insertmacro IsShortcutTarget "$SMPROGRAMS\Hera.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro UnpinShortcut "$SMPROGRAMS\Hera.lnk"
        Delete "$SMPROGRAMS\Hera.lnk"
      ${EndIf}
    hera_uninstall_shortcut_done:
  ${EndIf}
!macroend
