; Veena Windows installer (per-user install, no administrator rights needed).
; Custom branded setup page with rounded window edges.
; Build with: node scripts/build-windows-installer.mjs

Unicode true
ManifestDPIAware true

SetCompressor /SOLID lzma
SetCompressorDictSize 64

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "nsDialogs.nsh"
!include "WinMessages.nsh"
!include "WinVer.nsh"

!pragma warning disable 8000 ; custom page handles install itself, no instfiles page

!define APP_NAME "Veena"
!define APP_EXE "Veena.exe"
!ifndef VERSION
  !define VERSION "0.1.0"
!endif
!ifndef VERSION4
  !define VERSION4 "${VERSION}.0"
!endif
!ifndef PACKAGE_MB
  !define PACKAGE_MB "140"
!endif
!ifndef SOURCE_DIR
  !define SOURCE_DIR "..\dist\Veena-win32-x64"
!endif
!ifndef ASSETS_DIR
  !define ASSETS_DIR "assets"
!endif
!ifndef FONTS_DIR
  !define FONTS_DIR "fonts"
!endif

!ifndef OUTFILE
  !define OUTFILE "..\dist\Veena-Setup-${VERSION}.exe"
!endif
!ifndef INSTALL_SUBDIR
  !define INSTALL_SUBDIR "Veena"
!endif

Name "Veena"
Caption "Veena Setup"
BrandingText "Veena - music player"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${INSTALL_SUBDIR}"
!ifndef NO_INSTALLDIR_REG
  InstallDirRegKey HKCU "Software\Veena" "InstallDir"
!endif
RequestExecutionLevel user
ShowInstDetails nevershow
ShowUninstDetails nevershow
AutoCloseWindow false
AllowRootDirInstall false
CRCCheck on
XPStyle on

; Use the bundled Geist font for every wizard page and control.
SetFont /LANG=${LANG_ENGLISH} "Geist" 9

; Load the bundled Geist font files privately into this process so Windows
; resolves CreateFont "Geist" without installing the font system-wide.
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
VIAddVersionKey /LANG=1033 "ProductName" "Veena"
VIAddVersionKey /LANG=1033 "CompanyName" "Veena"
VIAddVersionKey /LANG=1033 "FileDescription" "Veena Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Veena"
VIAddVersionKey /LANG=1033 "ProductVersion" "${VERSION}"

; ---------------------------------------------------------------------------
; Uninstaller branding (MUI2)
; ---------------------------------------------------------------------------

!define MUI_ICON "${ASSETS_DIR}\icon.ico"
!define MUI_UNICON "${ASSETS_DIR}\icon.ico"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "${ASSETS_DIR}\header.bmp"
!define MUI_HEADERIMAGE_RIGHT
!define MUI_WELCOMEFINISHPAGE_BITMAP "${ASSETS_DIR}\welcome.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "${ASSETS_DIR}\welcome.bmp"
!define MUI_UNCONFIRMPAGE_TEXT_TOP "Remove Veena from your computer?"
!define MUI_UNCONFIRMPAGE_TEXT_LOCATION "Uninstall Veena from this folder:"
!define MUI_UNFINISHPAGE_TITLE "Veena was removed"
!define MUI_UNFINISHPAGE_TEXT "Veena has been removed from your computer.$\r$\n$\r$\nYour music library, playlists and settings are kept unless you chose to delete them."

; Installer uses one custom page. Uninstaller keeps the standard wizard pages.
Page custom SetupPage
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.StyleWelcome
!insertmacro MUI_UNPAGE_WELCOME
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.StyleConfirm
!insertmacro MUI_UNPAGE_CONFIRM
UninstPage custom un.DataPage un.DataPageLeave
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.StyleInstFiles
!insertmacro MUI_UNPAGE_INSTFILES
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.StyleFinish
!insertmacro MUI_UNPAGE_FINISH
!define MUI_CUSTOMFUNCTION_UNGUIINIT un.LoadGeistFonts

!insertmacro MUI_LANGUAGE "English"
; MUI creates its header and title labels from $(^Font); override it with Geist.
LangString ^Font ${LANG_ENGLISH} "Geist"

; ---------------------------------------------------------------------------
; State
; ---------------------------------------------------------------------------

Var DIALOG
Var ImgHandle
Var BgInstall
Var BgBusy
Var BgDone
Var PathText
Var ChangeBtn
Var PackageText
Var CancelBtn
Var CloseBtn
Var InstallBtn
Var FinishBtn
Var StartBoxOn
Var StartBoxOff
Var StartText
Var DeskBoxOn
Var DeskBoxOff
Var DeskText
Var LaunchBoxOn
Var LaunchBoxOff
Var LaunchText
Var StartMenuCheck
Var DesktopCheck
Var LaunchAppCheck
Var Installing
Var Installed
Var FontBody
Var FontBold
Var FontSmall
Var FontPath
Var DeleteUserDataCheckbox
Var DeleteUserDataCheck

; ---------------------------------------------------------------------------
; Control helpers
; ---------------------------------------------------------------------------

!macro TextLabel VAR STYLES X Y W H TEXT
  nsDialogs::CreateControl STATIC ${WS_VISIBLE}|${WS_CHILD}|${WS_CLIPSIBLINGS}|${SS_NOTIFY}|${STYLES} ${WS_EX_TRANSPARENT} ${X} ${Y} ${W} ${H} "${TEXT}"
  Pop ${VAR}
!macroend

!macro ImageCtl VAR X Y W H FILE
  nsDialogs::CreateControl STATIC ${WS_VISIBLE}|${WS_CHILD}|${WS_CLIPSIBLINGS}|${SS_BITMAP}|${SS_NOTIFY} 0 ${X} ${Y} ${W} ${H} ""
  Pop ${VAR}
  ${NSD_SetImage} ${VAR} "$PLUGINSDIR\${FILE}" $ImgHandle
!macroend

; ---------------------------------------------------------------------------
; Installer init
; ---------------------------------------------------------------------------

Function .onInit
  SetShellVarContext current
  !insertmacro LoadGeistFonts
  StrCpy $StartMenuCheck "1"
  StrCpy $DesktopCheck "1"
  StrCpy $LaunchAppCheck "1"
  StrCpy $Installing "0"
  StrCpy $Installed "0"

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

; ---------------------------------------------------------------------------
; Custom setup page
; ---------------------------------------------------------------------------

Function SetupPage
  InitPluginsDir
  File /oname=$PLUGINSDIR\setup-install.bmp "${ASSETS_DIR}\setup-install.bmp"
  File /oname=$PLUGINSDIR\setup-busy.bmp "${ASSETS_DIR}\setup-busy.bmp"
  File /oname=$PLUGINSDIR\setup-done.bmp "${ASSETS_DIR}\setup-done.bmp"
  File /oname=$PLUGINSDIR\btn-install.bmp "${ASSETS_DIR}\btn-install.bmp"
  File /oname=$PLUGINSDIR\btn-finish.bmp "${ASSETS_DIR}\btn-finish.bmp"
  File /oname=$PLUGINSDIR\check-on.bmp "${ASSETS_DIR}\check-on.bmp"
  File /oname=$PLUGINSDIR\check-off.bmp "${ASSETS_DIR}\check-off.bmp"
  File /oname=$PLUGINSDIR\close.bmp "${ASSETS_DIR}\close.bmp"

  ; Match the bitmap text sizes on the setup background (sub 12.5px, section 12px,
  ; button 14.5px) so the live controls sit in the same visual hierarchy.
  CreateFont $FontBody "Geist" 11 500
  CreateFont $FontPath "Geist" 12 500
  CreateFont $FontBold "Geist" 11 700
  CreateFont $FontSmall "Geist" 9 400

  nsDialogs::Create 1018
  Pop $DIALOG
  ${If} $DIALOG == error
    Abort
  ${EndIf}

  ; Backgrounds for the three states.
  !insertmacro ImageCtl $BgInstall 0 0 880 600 setup-install.bmp
  !insertmacro ImageCtl $BgBusy 0 0 880 600 setup-busy.bmp
  !insertmacro ImageCtl $BgDone 0 0 880 600 setup-done.bmp
  ShowWindow $BgBusy ${SW_HIDE}
  ShowWindow $BgDone ${SW_HIDE}

  ; Target folder card.
  !insertmacro TextLabel $PathText ${SS_ENDELLIPSIS} 372 197 332 24 "$INSTDIR"
  SetCtlColors $PathText 0xF5F3FF 0x1C1730
  SendMessage $PathText ${WM_SETFONT} $FontPath 1

  !insertmacro TextLabel $ChangeBtn ${SS_RIGHT}|${SS_CENTERIMAGE} 736 195 72 26 "Change"
  SetCtlColors $ChangeBtn 0xFF85BD 0x1C1730
  SendMessage $ChangeBtn ${WM_SETFONT} $FontBold 1
  ${NSD_OnClick} $ChangeBtn OnChangeFolder

  !insertmacro TextLabel $PackageText ${SS_LEFT} 372 232 220 18 "Package ${PACKAGE_MB} MB"
  SetCtlColors $PackageText 0xA9A2C9 0x1C1730
  SendMessage $PackageText ${WM_SETFONT} $FontSmall 1

  ; Option rows.
  !insertmacro ImageCtl $StartBoxOff 352 333 18 18 check-off.bmp
  !insertmacro ImageCtl $StartBoxOn 352 333 18 18 check-on.bmp
  ${NSD_OnClick} $StartBoxOn OnStartMenuToggle
  ${NSD_OnClick} $StartBoxOff OnStartMenuToggle
  ShowWindow $StartBoxOff ${SW_HIDE}
  !insertmacro TextLabel $StartText ${SS_CENTERIMAGE} 384 330 380 24 "Create a Start menu entry"
  SetCtlColors $StartText 0xE9E4FF 0x120F20
  SendMessage $StartText ${WM_SETFONT} $FontBody 1
  ${NSD_OnClick} $StartText OnStartMenuToggle

  !insertmacro ImageCtl $DeskBoxOff 352 369 18 18 check-off.bmp
  !insertmacro ImageCtl $DeskBoxOn 352 369 18 18 check-on.bmp
  ${NSD_OnClick} $DeskBoxOn OnDesktopToggle
  ${NSD_OnClick} $DeskBoxOff OnDesktopToggle
  ShowWindow $DeskBoxOff ${SW_HIDE}
  !insertmacro TextLabel $DeskText ${SS_CENTERIMAGE} 384 366 380 24 "Create a desktop shortcut"
  SetCtlColors $DeskText 0xE9E4FF 0x120F20
  SendMessage $DeskText ${WM_SETFONT} $FontBody 1
  ${NSD_OnClick} $DeskText OnDesktopToggle

  !insertmacro ImageCtl $LaunchBoxOff 352 405 18 18 check-off.bmp
  !insertmacro ImageCtl $LaunchBoxOn 352 405 18 18 check-on.bmp
  ${NSD_OnClick} $LaunchBoxOn OnLaunchToggle
  ${NSD_OnClick} $LaunchBoxOff OnLaunchToggle
  ShowWindow $LaunchBoxOff ${SW_HIDE}
  !insertmacro TextLabel $LaunchText ${SS_CENTERIMAGE} 384 402 380 24 "Start Veena after installation"
  SetCtlColors $LaunchText 0xE9E4FF 0x120F20
  SendMessage $LaunchText ${WM_SETFONT} $FontBody 1
  ${NSD_OnClick} $LaunchText OnLaunchToggle

  ; Footer actions.
  !insertmacro TextLabel $CancelBtn ${SS_CENTERIMAGE} 352 500 120 46 "Cancel"
  SetCtlColors $CancelBtn 0xB8B1D8 0x120F20
  SendMessage $CancelBtn ${WM_SETFONT} $FontBody 1
  ${NSD_OnClick} $CancelBtn OnCancelClick

  !insertmacro ImageCtl $InstallBtn 672 500 156 46 btn-install.bmp
  ${NSD_OnClick} $InstallBtn OnInstallClick

  !insertmacro ImageCtl $FinishBtn 672 500 156 46 btn-finish.bmp
  ShowWindow $FinishBtn ${SW_HIDE}
  ${NSD_OnClick} $FinishBtn OnFinishClick

  !insertmacro ImageCtl $CloseBtn 816 28 28 28 close.bmp
  ${NSD_OnClick} $CloseBtn OnCancelClick

  ; Keep all backgrounds below the interactive controls (HWND_BOTTOM = 1).
  System::Call 'user32::SetWindowPos(p $BgDone, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  System::Call 'user32::SetWindowPos(p $BgBusy, p 1, i 0, i 0, i 0, i 0, i 0x13)'
  System::Call 'user32::SetWindowPos(p $BgInstall, p 1, i 0, i 0, i 0, i 0, i 0x13)'

  Call HideParentControls
  Call ShapeWindow
  nsDialogs::Show
FunctionEnd

!macro HideParentCtl ID
  GetDlgItem $0 $HWNDPARENT ${ID}
  ${If} $0 P<> 0
    ShowWindow $0 ${SW_HIDE}
  ${EndIf}
!macroend

Function HideParentControls
  ; Hide NSIS wizard header, line, and stock buttons so the custom page fills the window.
  !insertmacro HideParentCtl 1
  !insertmacro HideParentCtl 2
  !insertmacro HideParentCtl 3
  !insertmacro HideParentCtl 1028
  !insertmacro HideParentCtl 1256
  !insertmacro HideParentCtl 1035
  !insertmacro HideParentCtl 1037
  !insertmacro HideParentCtl 1038
  !insertmacro HideParentCtl 1039
  !insertmacro HideParentCtl 1045
FunctionEnd

Function ShapeWindow
  ; Remove caption, frame, and system menu for a custom borderless window.
  System::Call 'user32::GetWindowLongW(p $HWNDPARENT, i -16) i .r0'
  IntOp $0 $0 & 0xFF31FFFF
  System::Call 'user32::SetWindowLongW(p $HWNDPARENT, i -16, i r0)'

  ; Center the 880x600 window on the screen.
  System::Call 'user32::GetSystemMetrics(i 0) i .r1' ; SM_CXSCREEN
  System::Call 'user32::GetSystemMetrics(i 1) i .r2' ; SM_CYSCREEN
  IntOp $1 $1 - 880
  IntOp $1 $1 / 2
  IntOp $2 $2 - 600
  IntOp $2 $2 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r1, i r2, i 880, i 600, i 0x24)'
  System::Call 'user32::SetWindowPos(p $DIALOG, p 0, i 0, i 0, i 880, i 600, i 0x14)'

  ; Rounded window edges: native rounding on Windows 11, region on Windows 10.
  ${If} ${AtLeastWin11}
    System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, *i 2, i 4) i .r0'
  ${Else}
    System::Call 'gdi32::CreateRoundRectRgn(i 0, i 0, i 880, i 600, i 28, i 28) p .r0'
    System::Call 'user32::SetWindowRgn(p $HWNDPARENT, p r0, i 1)'
  ${EndIf}
FunctionEnd

Function ForceRepaint
  System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x185)'
  System::Call 'user32::UpdateWindow(p $HWNDPARENT)'
FunctionEnd

; ---------------------------------------------------------------------------
; Option toggles
; ---------------------------------------------------------------------------

Function OnStartMenuToggle
  Pop $0 # HWND
  ${If} $StartMenuCheck == "1"
    StrCpy $StartMenuCheck "0"
    ShowWindow $StartBoxOn ${SW_HIDE}
    ShowWindow $StartBoxOff ${SW_SHOW}
  ${Else}
    StrCpy $StartMenuCheck "1"
    ShowWindow $StartBoxOff ${SW_HIDE}
    ShowWindow $StartBoxOn ${SW_SHOW}
  ${EndIf}
FunctionEnd

Function OnDesktopToggle
  Pop $0 # HWND
  ${If} $DesktopCheck == "1"
    StrCpy $DesktopCheck "0"
    ShowWindow $DeskBoxOn ${SW_HIDE}
    ShowWindow $DeskBoxOff ${SW_SHOW}
  ${Else}
    StrCpy $DesktopCheck "1"
    ShowWindow $DeskBoxOff ${SW_HIDE}
    ShowWindow $DeskBoxOn ${SW_SHOW}
  ${EndIf}
FunctionEnd

Function OnLaunchToggle
  Pop $0 # HWND
  ${If} $LaunchAppCheck == "1"
    StrCpy $LaunchAppCheck "0"
    ShowWindow $LaunchBoxOn ${SW_HIDE}
    ShowWindow $LaunchBoxOff ${SW_SHOW}
  ${Else}
    StrCpy $LaunchAppCheck "1"
    ShowWindow $LaunchBoxOff ${SW_HIDE}
    ShowWindow $LaunchBoxOn ${SW_SHOW}
  ${EndIf}
FunctionEnd

; ---------------------------------------------------------------------------
; Actions
; ---------------------------------------------------------------------------

Function OnChangeFolder
  Pop $0 # HWND
  nsDialogs::SelectFolderDialog "Choose where Veena should be installed" "$INSTDIR"
  Pop $0
  ${If} $0 != "error"
  ${AndIf} $0 != ""
    StrCpy $INSTDIR $0
    ${NSD_SetText} $PathText "$INSTDIR"
  ${EndIf}
FunctionEnd

Function OnCancelClick
  Pop $0 # HWND
  ${If} $Installing == "1"
    Return
  ${EndIf}
  ; Quit does not work inside nsDialogs callbacks; trigger the cancel command instead.
  SendMessage $HWNDPARENT ${WM_COMMAND} 2 0
FunctionEnd

Function ShowConfigHidden
  ; Hide every control of the setup form. The close button stays visible.
  ShowWindow $PathText ${SW_HIDE}
  ShowWindow $ChangeBtn ${SW_HIDE}
  ShowWindow $PackageText ${SW_HIDE}
  ShowWindow $StartBoxOn ${SW_HIDE}
  ShowWindow $StartBoxOff ${SW_HIDE}
  ShowWindow $StartText ${SW_HIDE}
  ShowWindow $DeskBoxOn ${SW_HIDE}
  ShowWindow $DeskBoxOff ${SW_HIDE}
  ShowWindow $DeskText ${SW_HIDE}
  ShowWindow $LaunchBoxOn ${SW_HIDE}
  ShowWindow $LaunchBoxOff ${SW_HIDE}
  ShowWindow $LaunchText ${SW_HIDE}
  ShowWindow $CancelBtn ${SW_HIDE}
  ShowWindow $InstallBtn ${SW_HIDE}
  ShowWindow $FinishBtn ${SW_HIDE}
FunctionEnd

Function ShowBusyState
  Call ShowConfigHidden
  ShowWindow $BgBusy ${SW_SHOW}
  ShowWindow $BgInstall ${SW_HIDE}
  ShowWindow $BgDone ${SW_HIDE}
FunctionEnd

Function ShowDoneState
  Call ShowConfigHidden
  ShowWindow $BgDone ${SW_SHOW}
  ShowWindow $BgBusy ${SW_HIDE}
  ShowWindow $BgInstall ${SW_HIDE}
  ShowWindow $FinishBtn ${SW_SHOW}
FunctionEnd

Function OnInstallClick
  Pop $0 # HWND
  ${If} $Installing == "1"
    Return
  ${EndIf}
  ${If} $Installed == "1"
    Return
  ${EndIf}
  ${If} $INSTDIR == ""
    MessageBox MB_OK|MB_ICONEXCLAMATION "Choose a folder where Veena should be installed."
    Return
  ${EndIf}

  StrCpy $Installing "1"
  Call ShowBusyState
  Call ForceRepaint
  Call DoInstall
  StrCpy $Installing "0"
  StrCpy $Installed "1"
  Call ShowDoneState
  Call ForceRepaint
FunctionEnd

Function DoInstall
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "${SOURCE_DIR}\*.*"

  ${If} $StartMenuCheck == "1"
    CreateDirectory "$SMPROGRAMS"
    CreateShortCut "$SMPROGRAMS\Veena.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Veena music player"
  ${EndIf}
  ${If} $DesktopCheck == "1"
    CreateShortCut "$DESKTOP\Veena.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\${APP_EXE}" 0 SW_SHOWNORMAL "" "Veena music player"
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
FunctionEnd

Function OnFinishClick
  Pop $0 # HWND
  ${If} $LaunchAppCheck == "1"
    Exec '"$INSTDIR\${APP_EXE}"'
  ${EndIf}
  ; Quit does not work inside nsDialogs callbacks; trigger the cancel command instead.
  SendMessage $HWNDPARENT ${WM_COMMAND} 2 0
FunctionEnd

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

; Extract and load Geist when the uninstaller GUI starts. Doing this in
; un.onInit prevents the wizard pages from drawing.
Function un.LoadGeistFonts
  !insertmacro LoadGeistFonts
  CreateFont $FontBold "Geist" 14 700
  CreateFont $FontBody "Geist" 9 400
  ; Style the outer wizard window, header text, branding text and stock buttons.
  SendMessage $HWNDPARENT ${WM_SETFONT} $FontBody 1
  GetDlgItem $0 $HWNDPARENT 1037
  SendMessage $0 ${WM_SETFONT} $FontBold 1
  GetDlgItem $0 $HWNDPARENT 1038
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  GetDlgItem $0 $HWNDPARENT 1256
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  GetDlgItem $0 $HWNDPARENT 1028
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  Call un.StyleButtons
FunctionEnd

Function un.StyleButtons
  GetDlgItem $0 $HWNDPARENT 1
  ${If} $0 P<> 0
    SendMessage $0 ${WM_SETFONT} $FontBody 1
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 2
  ${If} $0 P<> 0
    SendMessage $0 ${WM_SETFONT} $FontBody 1
  ${EndIf}
  GetDlgItem $0 $HWNDPARENT 3
  ${If} $0 P<> 0
    SendMessage $0 ${WM_SETFONT} $FontBody 1
  ${EndIf}
FunctionEnd

Function un.StyleWelcome
  CreateFont $FontBold "Geist" 12 700
  CreateFont $FontBody "Geist" 9 400
  SendMessage $mui.WelcomePage.Title ${WM_SETFONT} $FontBold 1
  SendMessage $mui.WelcomePage.Text ${WM_SETFONT} $FontBody 1
  Call un.StyleButtons
FunctionEnd

Function un.StyleConfirm
  CreateFont $FontBody "Geist" 9 400
  ; MUI fills these handles before the custom SHOW callback runs.
  SendMessage $mui.UnConfirmPage.Text ${WM_SETFONT} $FontBody 1
  SendMessage $mui.UnConfirmPage.DirectoryText ${WM_SETFONT} $FontBody 1
  SendMessage $mui.UnConfirmPage.Directory ${WM_SETFONT} $FontBody 1
  GetDlgItem $0 $HWNDPARENT 1037
  SendMessage $0 ${WM_SETFONT} $FontBold 1
  GetDlgItem $0 $HWNDPARENT 1038
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  GetDlgItem $0 $HWNDPARENT 1256
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  Call un.StyleButtons
FunctionEnd

Function un.StyleInstFiles
  CreateFont $FontBody "Geist" 9 400
  SendMessage $mui.InstFilesPage.Text ${WM_SETFONT} $FontBody 1
  SendMessage $mui.InstFilesPage.Log ${WM_SETFONT} $FontBody 1
  SendMessage $mui.InstFilesPage.ShowLogButton ${WM_SETFONT} $FontBody 1
  Call un.StyleButtons
FunctionEnd

Function un.StyleFinish
  CreateFont $FontBold "Geist" 12 700
  CreateFont $FontBody "Geist" 9 400
  SendMessage $mui.FinishPage.Title ${WM_SETFONT} $FontBold 1
  SendMessage $mui.FinishPage.Text ${WM_SETFONT} $FontBody 1
  Call un.StyleButtons
FunctionEnd

Function un.DataPage
  !insertmacro MUI_HEADER_TEXT "Your library" "Choose what to do with your Veena data."
  CreateFont $FontBody "Geist" 9 400
  CreateFont $FontBold "Geist" 10 600
  GetDlgItem $0 $HWNDPARENT 1037
  SendMessage $0 ${WM_SETFONT} $FontBold 1
  GetDlgItem $0 $HWNDPARENT 1038
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  GetDlgItem $0 $HWNDPARENT 1256
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateLabel} 0 6u 100% 34u "Your playlists, listening history and settings are stored separately from the app. Keep them if you plan to install Veena again."
  Pop $0
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  ${NSD_CreateCheckbox} 0 54u 100% 14u "Also delete my Veena library, playlists and settings"
  Pop $DeleteUserDataCheckbox
  SendMessage $DeleteUserDataCheckbox ${WM_SETFONT} $FontBody 1
  ${NSD_SetState} $DeleteUserDataCheckbox ${BST_UNCHECKED}
  ${NSD_CreateLabel} 0 86u 100% 34u "This removes the Veena data folder for your Windows user account. This cannot be undone."
  Pop $0
  SendMessage $0 ${WM_SETFONT} $FontBody 1
  Call un.StyleButtons

  nsDialogs::Show
FunctionEnd

Function un.DataPageLeave
  ${NSD_GetState} $DeleteUserDataCheckbox $DeleteUserDataCheck
FunctionEnd

; Install runs from the custom page, so this section stays empty.
Section "Veena" SecMain
SectionEnd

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
