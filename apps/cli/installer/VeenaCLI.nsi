; Veena CLI Windows installer (per-user install, no administrator rights needed).
; Installs the `veena` command with its bundled Node.js runtime and local server,
; and adds the install folder to the user PATH.
; Build with: node scripts/build-cli-installers.mjs win32

Unicode true
ManifestDPIAware true

SetCompressor /SOLID lzma
SetCompressorDictSize 64

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "WinVer.nsh"
!include "StrFunc.nsh"

${StrStr}
${UnStrStr}
${StrRep}
${UnStrRep}

!define APP_NAME "Veena CLI"
!ifndef VERSION
  !define VERSION "0.1.0"
!endif
!ifndef VERSION4
  !define VERSION4 "${VERSION}.0"
!endif
!ifndef SOURCE_DIR
  !define SOURCE_DIR "..\dist\stage\win32-x64\veena-cli"
!endif
!ifndef OUTFILE
  !define OUTFILE "..\dist\Veena-CLI-Setup-${VERSION}.exe"
!endif
!ifndef ASSETS_DIR
  !define ASSETS_DIR "..\..\desktop\installer\assets"
!endif
!ifndef FONTS_DIR
  !define FONTS_DIR "..\..\desktop\installer\fonts"
!endif

Name "Veena CLI"
Caption "Veena CLI Setup"
BrandingText "Veena CLI - terminal music player"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\Veena CLI"
InstallDirRegKey HKCU "Software\VeenaCLI" "InstallDir"
RequestExecutionLevel user
ShowInstDetails nevershow
ShowUninstDetails nevershow
AutoCloseWindow false
AllowRootDirInstall false
CRCCheck on
XPStyle on

; Use the bundled Geist font for the wizard pages and controls.
SetFont /LANG=${LANG_ENGLISH} "Geist" 9

!macro LoadGeistFonts
  InitPluginsDir
  File /oname=$PLUGINSDIR\Geist-Regular.ttf "${FONTS_DIR}\Geist-Regular.ttf"
  File /oname=$PLUGINSDIR\Geist-Medium.ttf "${FONTS_DIR}\Geist-Medium.ttf"
  File /oname=$PLUGINSDIR\Geist-SemiBold.ttf "${FONTS_DIR}\Geist-SemiBold.ttf"
  File /oname=$PLUGINSDIR\Geist-Bold.ttf "${FONTS_DIR}\Geist-Bold.ttf"
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\Geist-Regular.ttf", i 0x10, p 0)'
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\Geist-Medium.ttf", i 0x10, p 0)'
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\Geist-SemiBold.ttf", i 0x10, p 0)'
  System::Call 'gdi32::AddFontResourceExW(w "$PLUGINSDIR\Geist-Bold.ttf", i 0x10, p 0)'
!macroend

VIProductVersion "${VERSION4}"
VIAddVersionKey /LANG=1033 "ProductName" "Veena CLI"
VIAddVersionKey /LANG=1033 "CompanyName" "Veena"
VIAddVersionKey /LANG=1033 "FileDescription" "Veena CLI Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Veena"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"

; ---------------------------------------------------------------------------
; Wizard appearance (MUI2, branded with the desktop app artwork)
; ---------------------------------------------------------------------------

!define MUI_ICON "${ASSETS_DIR}\icon.ico"
!define MUI_UNICON "${ASSETS_DIR}\icon.ico"
!define MUI_ABORTWARNING
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${ASSETS_DIR}\header.bmp"
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS_DIR}\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ASSETS_DIR}\welcome.bmp"

!define MUI_WELCOMEPAGE_TITLE "Welcome to Veena CLI ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "This installs the Veena terminal app and the veena command on this computer.$\r$\n$\r$\nVeena CLI includes its own Node.js runtime, the Veena server and the Rust/WASM core, so it works without extra setup. The installer adds the command to your PATH.$\r$\n$\r$\nYour playlists are saved in %USERPROFILE%\.veena\data.$\r$\n$\r$\nClick Next to continue."

!define MUI_DIRECTORYPAGE_TEXT_TOP "Choose where Veena CLI should be installed. The app, the local server and the Node.js runtime are copied to this folder."
!define MUI_DIRECTORYPAGE_TEXT_DESTINATION "Destination folder:"

!define MUI_FINISHPAGE_TITLE "Veena CLI is installed"
!define MUI_FINISHPAGE_TEXT "Veena CLI is installed and added to your PATH.$\r$\n$\r$\nOpen a new terminal (Command Prompt, PowerShell or Git Bash) and type:$\r$\n$\r$\n    veena$\r$\n$\r$\nIf a terminal was already open, close it and open it again to load the new PATH."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "Start Veena CLI in a new terminal"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchCli

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!define MUI_UNCONFIRMPAGE_TEXT_TOP "Remove Veena CLI from your computer?"
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "Uninstall Veena CLI from this folder:"
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"
LangString ^Font ${LANG_ENGLISH} "Geist"

; ---------------------------------------------------------------------------
; Init
; ---------------------------------------------------------------------------

Function .onInit
  SetShellVarContext current
  !insertmacro LoadGeistFonts
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONEXCLAMATION "Veena CLI requires Windows 10 or later." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext current
  !insertmacro LoadGeistFonts
FunctionEnd

; ---------------------------------------------------------------------------
; PATH helpers
; ---------------------------------------------------------------------------

Function AddToPath
  ReadRegStr $0 HKCU "Environment" "Path"
  ${If} $0 == ""
    WriteRegExpandStr HKCU "Environment" "Path" "$INSTDIR"
  ${Else}
    ${StrStr} $1 "$0;" "$INSTDIR;"
    ${If} $1 == ""
      StrCpy $0 "$0;$INSTDIR"
      WriteRegExpandStr HKCU "Environment" "Path" "$0"
    ${EndIf}
  ${EndIf}
  System::Call 'user32::SendMessageTimeoutW(p 0xFFFF, i 0x001A, p 0, w "Environment", i 0, i 5000, *i .r0)'
FunctionEnd

Function un.RemoveFromPath
  ReadRegStr $0 HKCU "Environment" "Path"
  ${If} $0 != ""
    ${UnStrRep} $1 "$0" ";$INSTDIR" ""
    ${If} $1 == $0
      ${UnStrRep} $1 "$0" "$INSTDIR;" ""
      ${If} $1 == $0
        ${UnStrRep} $1 "$0" "$INSTDIR" ""
      ${EndIf}
    ${EndIf}
    WriteRegExpandStr HKCU "Environment" "Path" "$1"
    System::Call 'user32::SendMessageTimeoutW(p 0xFFFF, i 0x001A, p 0, w "Environment", i 0, i 5000, *i .r0)'
  ${EndIf}
FunctionEnd

Function LaunchCli
  Exec 'cmd.exe /K ""$INSTDIR\veena.cmd""'
FunctionEnd

; ---------------------------------------------------------------------------
; Install and uninstall
; ---------------------------------------------------------------------------

Section "Install Veena CLI" SecMain
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${SOURCE_DIR}\*.*"
  File /oname=veena.ico "${ASSETS_DIR}\icon.ico"

  CreateDirectory "$SMPROGRAMS"
  CreateShortCut "$SMPROGRAMS\Veena CLI.lnk" "$WINDIR\System32\cmd.exe" '/K ""$INSTDIR\veena.cmd""' "" 0 SW_SHOWNORMAL "" "Veena CLI - terminal music player"

  WriteUninstaller "$INSTDIR\Uninstall Veena CLI.exe"
  WriteRegStr HKCU "Software\VeenaCLI" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "DisplayName" "Veena CLI"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "Publisher" "Veena"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "DisplayIcon" "$INSTDIR\veena.ico"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "UninstallString" '"$INSTDIR\Uninstall Veena CLI.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "QuietUninstallString" '"$INSTDIR\Uninstall Veena CLI.exe" /S'
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI" "NoRepair" 1

  Call AddToPath
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Call un.RemoveFromPath
  Delete "$SMPROGRAMS\Veena CLI.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\VeenaCLI"
  DeleteRegKey HKCU "Software\VeenaCLI"
  RMDir /r "$INSTDIR"
SectionEnd
