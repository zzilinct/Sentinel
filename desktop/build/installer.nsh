; Remove only Sentinel's own files.
;
; The default removes the whole install folder. Someone who installs into a
; folder that holds other things (on one computer, D:\apps\Sentinel, which was
; also a source checkout) loses all of it. Only the files Sentinel ships are
; removed here, and the folder itself only if nothing else is left in it.
!macro customRemoveFiles
  Delete "$INSTDIR\Sentinel.exe"
  Delete "$INSTDIR\LICENSE.electron.txt"
  Delete "$INSTDIR\LICENSES.chromium.html"
  Delete "$INSTDIR\chrome_100_percent.pak"
  Delete "$INSTDIR\chrome_200_percent.pak"
  Delete "$INSTDIR\resources.pak"
  Delete "$INSTDIR\d3dcompiler_47.dll"
  Delete "$INSTDIR\dxcompiler.dll"
  Delete "$INSTDIR\dxil.dll"
  Delete "$INSTDIR\ffmpeg.dll"
  Delete "$INSTDIR\libEGL.dll"
  Delete "$INSTDIR\libGLESv2.dll"
  Delete "$INSTDIR\vk_swiftshader.dll"
  Delete "$INSTDIR\vk_swiftshader_icd.json"
  Delete "$INSTDIR\vulkan-1.dll"
  Delete "$INSTDIR\icudtl.dat"
  Delete "$INSTDIR\snapshot_blob.bin"
  Delete "$INSTDIR\v8_context_snapshot.bin"
  Delete "$INSTDIR\Uninstall Sentinel.exe"
  RMDir /r "$INSTDIR\locales"
  RMDir /r "$INSTDIR\resources"
  ; The uninstaller works from inside the folder (un.onInit), which keeps it from being removed: step out first.
  SetOutPath $TEMP
  RMDir "$INSTDIR"
!macroend

; Wait until no process runs from Sentinel.exe before touching a file.
;
; Sentinel's scanner writes the threat lists to disk in bulk. Ended in the middle of that, Windows keeps the process
; until the write is finished: it did so when the failure was reproduced on CI (up to 31 seconds), all other processes
; long gone. electron-builder's
; own check counts processes with (...).Count, which is empty in Windows PowerShell for exactly one, so that last
; process was "not running": the old files were locked, stayed, and the version being replaced was started again.
; The question asked here is the one that matters: can Sentinel.exe be written? (32 = in use by another process.)
!define SENTINEL_WAIT_MS 120000

!macro sentinelInUse RESULT
  StrCpy ${RESULT} 0
  System::Call 'kernel32::CreateFile(t "$INSTDIR\${APP_EXECUTABLE_FILENAME}", i 0x40000000, i 3, p 0, i 3, i 0, p 0) p.R8 ?e'
  Pop $R9
  ${if} $R8 <> -1
    System::Call 'kernel32::CloseHandle(p R8)'
  ${elseif} $R9 == 32
    StrCpy ${RESULT} 1
  ${endIf}
!macroend

!macro customCheckAppRunning
  ${if} ${isUpdated}
    Sleep 1300   ; the app that started this installer is quitting by itself
  ${endIf}
  !insertmacro sentinelInUse $R0
  ${if} $R0 == 1
    ${ifNot} ${isUpdated}
      MessageBox MB_OKCANCEL|MB_ICONEXCLAMATION "$(appRunning)" /SD IDOK IDOK sentinelWait
      Quit
    ${endIf}
    sentinelWait:
    DetailPrint "$(appClosing)"
    System::Call 'kernel32::SetEnvironmentVariable(t "SENTINEL_EXE", t "$INSTDIR\${APP_EXECUTABLE_FILENAME}")'
    System::Call 'kernel32::GetTickCount() i.R1'
    ${do}
      nsExec::Exec `"$PowerShellPath" -NoProfile -C "Get-CimInstance Win32_Process | ? { $$_.ExecutablePath -eq $$env:SENTINEL_EXE } | % { Stop-Process -Id $$_.ProcessId -Force }"`
      Pop $R2
      ${if} $R2 != 0
        nsExec::Exec `"$CmdPath" /C $SYSDIR\taskkill.exe /F /IM "${APP_EXECUTABLE_FILENAME}" /FI "USERNAME eq %USERNAME%"`
        Pop $R2
      ${endIf}
      Sleep 500
      !insertmacro sentinelInUse $R0
      System::Call 'kernel32::GetTickCount() i.R2'
      IntOp $R2 $R2 - $R1
      ${if} $R0 == 0
      ${orIf} $R2 > ${SENTINEL_WAIT_MS}
        ${exitDo}
      ${endIf}
    ${loop}
    !ifndef BUILD_UNINSTALLER
      ${if} $R0 == 1
        MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(appCannotBeClosed)" /SD IDCANCEL IDRETRY sentinelWait
        ; Nothing was changed. The version that is installed is started again, and tries once more itself (updater.js).
        ${if} ${isForceRun}
        ${andIf} ${Silent}
          Exec '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --updated'
        ${endIf}
        SetErrorLevel 2
        Quit
      ${endIf}
    !endif
  ${endIf}
!macroend

; "Scan with Sentinel" in the right-click menu for files, registered for this Windows user by the app itself
; (desktop/src/scanmenu.js), the startup entry and the downloaded updates. Removed on uninstall; an update keeps them.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey HKCU "Software\Classes\*\shell\SentinelScan"
    ; The startup entry the app writes (Electron names it by the app's id). Left behind, Windows went on starting a
    ; program that was gone at every sign-in, and Task Manager listed it.
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.usesentinel.desktop"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.usesentinel.desktop"
    ; Downloaded updates (desktop/src/updater.js cacheDir): over 200 MB once an update has been fetched.
    RMDir /r "$LOCALAPPDATA\sentinel-desktop-updater"
    ; The copy of the last good installer kept while a new version proves itself (updater.js lastGoodDir).
    RMDir /r "$LOCALAPPDATA\sentinel-lastgood"
    ; Either of them on its way out, when Sentinel ended before it was deleted (updater.js oldDir).
    RMDir /r "$LOCALAPPDATA\sentinel-old-updates"
    ; The ransomware guard's decoys (desktop/src/ransomguard.js DECOY): three small hidden files.
    Delete "$DOCUMENTS\!Sentinel decoy, safe to ignore.rtf"
    Delete "$PICTURES\!Sentinel decoy, safe to ignore.rtf"
    Delete "$DESKTOP\!Sentinel decoy, safe to ignore.rtf"
  ${endIf}
!macroend
