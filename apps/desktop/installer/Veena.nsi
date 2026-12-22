; Veena Windows installer (per-user install, no administrator rights needed).
; Build with: node scripts/build-windows-installer.mjs

Unicode true
ManifestDPIAware true

SetCompressor /SOLID lzma
SetCompressorDictSize 64

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinVer.nsh"

!define APP_NAME "Veena"
!define APP_EXE "Veena.exe"
!ifndef VERSION
  !define VERSION "0.1.0"
!endif
!ifndef VERSION4
  !define VERSION4 "${VERSION}.0"
!endif
!ifndef SOURCE_DIR
  !define SOURCE_DIR "..\dist\Veena-win32-x64"
!endif
!ifndef ASSETS_DIR
  !define ASSETS_DIR "assets"
!endif

Name "Veena"
Caption "Veena Setup"
BrandingText "Veena - music player"
OutFile "..\dist\Veena-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\Veena"
InstallDirRegKey HKCU "Software\Veena" "InstallDir"
RequestExecutionLevel user
ShowInstDetails nevershow
ShowUninstDetails nevershow
AutoCloseWindow false
AllowRootDirInstall false
CRCCheck on
XPStyle on

VIProductVersion "${VERSION4}"
VIAddVersionKey /LANG=1033 "ProductName" "Veena"
VIAddVersionKey /LANG=1033 "CompanyName" "Veena"
VIAddVersionKey /LANG=1033 "FileDescription" "Veena Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Veena"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"

; ---------------------------------------------------------------------------
; Branding
; ---------------------------------------------------------------------------

!define MUI_ICON "${ASSETS_DIR}\icon.ico"
!define MUI_UNICON "${ASSETS_DIR}\icon.ico"
!define MUI_ABORTWARNING
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${ASSETS_DIR}\header.bmp"
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS_DIR}\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ASSETS_DIR}\welcome.bmp"

!define MUI_WELCOMEPAGE_TITLE "Welcome to Veena"
!define MUI_WELCOMEPAGE_TEXT "Veena brings your music, playlists and My radio together in one clean desktop app.$\r$\n$\r$\nThis wizard installs Veena for your Windows user account. No administrator rights or extra software are needed.$\r$\n$\r$\nClick Next to choose where Veena should be installed."
!define MUI_DIRECTORYPAGE_TEXT_TOP "Choose the folder where Veena will be installed. The default location is inside your user profile, so you do not need administrator rights."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "Install Veena in this folder:"
!define MUI_FINISHPAGE_TITLE "Veena is ready"
!define MUI_FINISHPAGE_TEXT "Veena is installed on your computer.$\r$\n$\r$\nYour library is stored in your Windows user profile. Open Veena from the Start menu or desktop shortcut at any time.$\r$\n$\r$\nClick Finish to close this setup."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Veena.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Launch Veena"
!define MUI_FINISHPAGE_NOREBOOTSUPPORT

!define MUI_UNCONFIRMPAGE_TEXT_TOP "Remove Veena from your computer?"
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "Uninstall Veena from this folder:"
!define MUI_UNFINISHPAGE_TITLE "Veena was removed"
!define MUI_UNFINISHPAGE_TEXT "Veena has been removed from your computer.$\r$\n$\r$\nYour music library, playlists and settings are kept unless you chose to delete them."

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom OptionsPage OptionsPageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.DataPage un.DataPageLeave
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_UNPAGE_FINISH

!insertmacro MUI_LANGUAGE "English"

; ---------------------------------------------------------------------------
; State
; ---------------------------------------------------------------------------

Var DesktopShortcutCheckbox
Var StartMenuCheckbox
Var DeleteUserDataCheckbox
Var DesktopShortcutCheck
Var StartMenuCheck
Var DeleteUserDataCheck

; ---------------------------------------------------------------------------
; Installer init and options page
; ---------------------------------------------------------------------------

Function .onInit
  SetShellVarContext current
  StrCpy $DesktopShortcutCheck ${BST_CHECKED}
  StrCpy $StartMenuCheck ${BST_CHECKED}

  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Veena requires Windows 10 or later." /SD IDOK
    Abort
  ${EndIf}

  ; Ask the user to close Veena first, so app files are not locked.
  nsExec::ExecToStack 'cmd.exe /C tasklist /FI "IMAGENAME eq Veena.exe" /NH | find /I "Veena.exe"'
  Pop $0
  Pop $1
  ${If} $0 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "Veena is running. Close Veena, then run the installer again." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function OptionsPage
  !insertmacro MUI_HEADER_TEXT "Shortcuts" "Choose where Veena appears."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 6u 100% 26u "Pick the shortcuts you want for Veena. You can change these later by running the installer again."
  Pop $0
  ${NSD_CreateCheckbox} 0 42u 100% 14u "Create a desktop shortcut"
  Pop $DesktopShortcutCheckbox
  ${NSD_SetState} $DesktopShortcutCheckbox ${BST_CHECKED}
  ${NSD_CreateCheckbox} 0 64u 100% 14u "Add Veena to the Start menu"
  Pop $StartMenuCheckbox
  ${NSD_SetState} $StartMenuCheckbox ${BST_CHECKED}
  ${NSD_CreateLabel} 0 102u 100% 46u "Veena stores your playlists, history and settings in your Windows user profile. The installer copies only the app files and does not need administrator rights."
  Pop $0

  nsDialogs::Show
FunctionEnd

Function OptionsPageLeave
  ${NSD_GetState} $DesktopShortcutCheckbox $DesktopShortcutCheck
  ${NSD_GetState} $StartMenuCheckbox $StartMenuCheck
FunctionEnd

; ---------------------------------------------------------------------------
; Install
; ---------------------------------------------------------------------------

Section "Veena" SecMain
  SectionIn RO
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${SOURCE_DIR}\*.*"

  ${If} $DesktopShortcutCheck == ${BST_CHECKED}
    CreateShortCut "$DESKTOP\Veena.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Veena music player"
  ${EndIf}
  ${If} $StartMenuCheck == ${BST_CHECKED}
    CreateDirectory "$SMPROGRAMS"
    CreateShortCut "$SMPROGRAMS\Veena.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Veena music player"
  ${EndIf}

  WriteUninstaller "$INSTDIR\Uninstall Veena.exe"
  WriteRegStr HKCU "Software\Veena" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "DisplayName" "Veena"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "Publisher" "Veena"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "DisplayIcon" "$INSTDIR\${APP_EXE}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "UninstallString" '"$INSTDIR\Uninstall Veena.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "QuietUninstallString" '"$INSTDIR\Uninstall Veena.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena" "NoRepair" 1
SectionEnd

; ---------------------------------------------------------------------------
; Uninstall
; ---------------------------------------------------------------------------

Function un.onInit
  SetShellVarContext current
  StrCpy $DeleteUserDataCheck 0
  ; Close Veena so the app files can be removed.
  nsExec::ExecToStack 'cmd.exe /C taskkill /F /IM Veena.exe >nul 2>&1'
  Pop $0
  Pop $1
FunctionEnd

Function un.DataPage
  !insertmacro MUI_HEADER_TEXT "Your library" "Choose what to do with your Veena data."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 6u 100% 34u "Your playlists, listening history and settings are stored separately from the app. Keep them if you plan to install Veena again."
  Pop $0
  ${NSD_CreateCheckbox} 0 54u 100% 14u "Also delete my Veena library, playlists and settings"
  Pop $DeleteUserDataCheckbox
  ${NSD_SetState} $DeleteUserDataCheckbox ${BST_UNCHECKED}
  ${NSD_CreateLabel} 0 86u 100% 34u "This removes the Veena data folder for your Windows user account. This cannot be undone."
  Pop $0

  nsDialogs::Show
FunctionEnd

Function un.DataPageLeave
  ${NSD_GetState} $DeleteUserDataCheckbox $DeleteUserDataCheck
FunctionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\Veena.lnk"
  Delete "$SMPROGRAMS\Veena.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\Veena"
  DeleteRegKey HKCU "Software\Veena"
  RMDir /r "$INSTDIR"
  ${If} $DeleteUserDataCheck == ${BST_CHECKED}
    RMDir /r "$APPDATA\veena-desktop"
  ${EndIf}
SectionEnd
