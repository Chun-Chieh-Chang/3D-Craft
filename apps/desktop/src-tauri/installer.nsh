; This file must stay UTF-8 with a BOM: makensis reads an included file without one in the system code page.
; Tauri runs this hook after SetOutPath and before the first File. SetOutPath says nothing when it cannot create $INSTDIR, so a folder the user cannot write to would only show up as "cannot open file for writing: desktop.exe".
!macro NSIS_HOOK_PREINSTALL
  Push $0
  ClearErrors
  FileOpen $0 "$INSTDIR\.3db-write-test" w
  ${If} ${Errors}
    MessageBox MB_OK|MB_ICONSTOP "無法寫入安裝資料夾：$\r$\n$INSTDIR$\r$\n$\r$\n請重新執行安裝程式，使用預設的安裝位置，或選一個您有寫入權限的資料夾。$\r$\n$\r$\nThe installation folder cannot be written to. Run the installer again and keep the default location, or choose a folder you can write to." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  FileClose $0
  Delete "$INSTDIR\.3db-write-test"
  Pop $0

  ; An in-place NSIS upgrade does not delete payload files absent from the new package, so a previous version's content-hashed assets would survive; wipe the sidecar payload before the files are laid down. The same for the engine process.
  RMDir /r "$INSTDIR\mcp"
  RMDir /r "$INSTDIR\engine"
!macroend
