; Installer hooks for the per-user beast installer.
; Keep one Start Menu shortcut named "Beast" so Windows Search finds the app.
; The installer runs silently during in-app updates, so this also recreates the
; shortcut when Tauri's own shortcut update steps are skipped.

!macro NSIS_HOOK_POSTINSTALL
  Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
  Delete "$SMPROGRAMS\Beast.lnk"
  CreateShortcut "$SMPROGRAMS\Beast.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\Beast.lnk"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    IfFileExists "$SMPROGRAMS\Beast.lnk" 0 beast_uninstall_shortcut_done
      !insertmacro IsShortcutTarget "$SMPROGRAMS\Beast.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${If} $ShortcutTargetMatches = 1
        !insertmacro UnpinShortcut "$SMPROGRAMS\Beast.lnk"
        Delete "$SMPROGRAMS\Beast.lnk"
      ${EndIf}
    beast_uninstall_shortcut_done:
  ${EndIf}
!macroend
