!include "FileFunc.nsh"
!include "LogicLib.nsh"

; The assisted template expands its finish page before customHeader.
!ifndef BUILD_UNINSTALLER
  !define /redef MUI_WELCOMEFINISHPAGE_BITMAP "${BUILD_RESOURCES_DIR}\installer-finish-sidebar.bmp"
!endif

; The include is read before builder's own script. Define the functions in
; customHeader after its registry keys, filenames and MUI languages are available.
Var limeaRegistered
Var limeaChosen
Var limeaTarget
Var limeaError
!ifdef BUILD_UNINSTALLER
  !define LimeaFn "un."
!else
  !define LimeaFn ""
  Var limeaFolderEdit
  Var limeaFreeSpaceLabel
  Var limeaVersion
!endif

!macro limeaStop
  MessageBox MB_OK|MB_ICONSTOP "$limeaError" /SD IDOK
  SetErrorLevel 2
  Quit
!macroend

!macro customHeader
  LangString LimeaScope ${LANG_ENGLISH} "Run this installer as the current user, without administrator privileges. An all-users installation must be managed separately."
  LangString LimeaScope ${LANG_SIMPCHINESE} "请使用当前用户的普通权限运行安装程序。已为所有用户安装的版本需单独管理。"
  LangString LimeaRecord ${LANG_ENGLISH} "The existing LimeA installation could not be verified. Check its registered location and uninstaller before continuing."
  LangString LimeaRecord ${LANG_SIMPCHINESE} "无法核实原有 LimeA 安装。请先核对登记的安装目录和卸载程序。"
  LangString LimeaPath ${LANG_ENGLISH} "Choose a local folder for LimeA. Its installation folder must be new or empty, outside the application data folder, and free of directory links."
  LangString LimeaPath ${LANG_SIMPCHINESE} "请选择本地目录。LimeA 的安装子目录必须为空或尚未创建，并且不能位于应用数据目录内或经过目录链接。"

  ; Return a canonical absolute drive path in limeaTarget, or an empty string.
  Function ${LimeaFn}LimeaCanonicalPath
    StrCpy $0 $limeaTarget 2 1
    StrCmp $0 ":\" 0 limeaInvalid
    System::Call 'shlwapi::PathGetDriveNumberW(w "$limeaTarget") i.r0'
    IntCmp $0 -1 limeaInvalid
    ; NSIS GetFullPathName fails for a not-yet-created leaf. The Win32 call
    ; resolves . and .. without requiring that the requested folder exist.
    System::Call 'kernel32::GetFullPathNameW(w "$limeaTarget", i ${NSIS_MAX_STRLEN}, w .r0, p 0) i.r4'
    IntCmp $4 0 limeaInvalid limeaInvalid
    IntCmp $4 ${NSIS_MAX_STRLEN} limeaInvalid 0 limeaInvalid
    StrCpy $limeaTarget $0
    limeaTrim:
      StrLen $0 $limeaTarget
      IntCmp $0 3 limeaDone limeaInvalid
      StrCpy $0 $limeaTarget 1 -1
      StrCmp $0 "\" 0 limeaDone
      StrCpy $limeaTarget $limeaTarget -1
      Goto limeaTrim
    limeaInvalid:
      StrCpy $limeaTarget ""
    limeaDone:
  FunctionEnd

  ; Validate both builder records before its installer can invoke an old
  ; uninstaller. Never change scope or fall back to an unrelated directory.
  Function ${LimeaFn}LimeaReadRegistration
    StrCpy $limeaError "$(LimeaScope)"
    ${If} ${UAC_IsAdmin}
    ${OrIf} ${isForAllUsers}
      Return
    ${EndIf}
    ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $1 HKLM "${UNINSTALL_REGISTRY_KEY}" UninstallString
    StrCmp $0 "" 0 limeaReadDone
    StrCmp $1 "" 0 limeaReadDone
    ReadRegStr $limeaRegistered HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    ReadRegStr $1 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    StrCpy $limeaError "$(LimeaRecord)"
    ${If} $limeaRegistered == ""
      StrCmp $1 "" 0 limeaReadDone
    ${Else}
      StrCpy $limeaTarget $limeaRegistered
      Call ${LimeaFn}LimeaCanonicalPath
      StrCmp $limeaTarget "" limeaReadDone
      StrCpy $limeaRegistered $limeaTarget
      StrCmp $1 '"$limeaRegistered\${UNINSTALL_FILENAME}" /currentuser' limeaRecordOk
      StrCmp $1 '"$limeaRegistered\${UNINSTALL_FILENAME}"' 0 limeaReadDone
      limeaRecordOk:
      IfFileExists "$limeaRegistered\${APP_EXECUTABLE_FILENAME}" 0 limeaReadDone
      IfFileExists "$limeaRegistered\${UNINSTALL_FILENAME}" 0 limeaReadDone
      IfFileExists "$limeaRegistered\resources\app.asar" 0 limeaReadDone
    ${EndIf}
    StrCpy $limeaError ""
    limeaReadDone:
  FunctionEnd

  Function ${LimeaFn}LimeaResolveTarget
    StrCpy $limeaTarget $limeaChosen
    Call ${LimeaFn}LimeaCanonicalPath
    StrCpy $limeaError "$(LimeaPath)"
    StrCmp $limeaTarget "" limeaResolveDone
    ${If} $limeaRegistered == ""
      ${GetFileName} "$limeaTarget" $0
      ${If} $0 != "${PRODUCT_FILENAME}"
        ${GetRoot} "$limeaTarget" $0
        StrCmp $limeaTarget "$0\" 0 +2
        StrCpy $limeaTarget $0
        StrCpy $limeaTarget "$limeaTarget\${PRODUCT_FILENAME}"
      ${EndIf}
    ${ElseIf} $limeaTarget != $limeaRegistered
      StrCpy $limeaError "$(LimeaRecord)"
      Return
    ${EndIf}
    ${GetRoot} "$limeaTarget" $1
    StrCmp $limeaTarget "$1\" limeaResolveDone
    StrCmp $limeaTarget "$LOCALAPPDATA" limeaResolveDone
    StrCmp $limeaTarget "$LOCALAPPDATA\Programs" limeaResolveDone
    StrCmp $limeaTarget "$DESKTOP" limeaResolveDone
    StrCmp $limeaTarget "$DOCUMENTS" limeaResolveDone
    StrCmp $limeaTarget "$TEMP" limeaResolveDone
    System::Call 'shlwapi::PathIsPrefixW(w "$WINDIR", w "$limeaTarget") i.r0'
    StrCmp $0 0 0 limeaResolveDone
    System::Call 'shlwapi::PathIsPrefixW(w "$APPDATA\${PRODUCT_FILENAME}", w "$limeaTarget") i.r0'
    StrCmp $0 0 0 limeaResolveDone
    System::Call 'shlwapi::PathIsPrefixW(w "$limeaTarget", w "$APPDATA\${PRODUCT_FILENAME}") i.r0'
    StrCmp $0 0 0 limeaResolveDone

    ; Fail closed on unreadable ancestors and junctions, including an empty
    ; directory linked elsewhere. Missing ancestors may be created on install.
    StrCpy $2 $limeaTarget
    limeaCheckAncestor:
      System::Call 'kernel32::GetFileAttributesW(w r2) i.r0 ?e'
      Pop $3
      ${If} $0 == -1
        ${If} $3 != 2
        ${AndIf} $3 != 3
          Return
        ${EndIf}
      ${Else}
        IntOp $3 $0 & 0x410
        IntCmp $3 0x10 0 limeaResolveDone limeaResolveDone
      ${EndIf}
      StrCmp $2 "$1\" limeaAncestorsOk
      ${GetParent} "$2" $2
      StrCmp $2 "$1" limeaAncestorsOk
      StrCmp $2 "" limeaResolveDone limeaCheckAncestor
    limeaAncestorsOk:
    ${If} $limeaRegistered == ""
      System::Call 'kernel32::GetFileAttributesW(w "$limeaTarget") i.r0'
      ${If} $0 != -1
        System::Call 'shlwapi::PathIsDirectoryEmptyW(w "$limeaTarget") i.r0'
        StrCmp $0 0 limeaResolveDone
      ${EndIf}
    ${EndIf}
    StrCpy $limeaError ""
    limeaResolveDone:
  FunctionEnd

  !ifndef BUILD_UNINSTALLER
    LangString LimeaLocation ${LANG_ENGLISH} "Installation folder"
    LangString LimeaLocation ${LANG_SIMPCHINESE} "安装位置"
    LangString LimeaChoose ${LANG_ENGLISH} "Choose the folder where LimeA will be installed for your account."
    LangString LimeaChoose ${LANG_SIMPCHINESE} "选择当前用户安装 LimeA 的位置。"
    LangString LimeaFolderGroup ${LANG_ENGLISH} "Destination folder"
    LangString LimeaFolderGroup ${LANG_SIMPCHINESE} "目标文件夹"
    LangString LimeaRequiredSpace ${LANG_ENGLISH} "Space required: $0"
    LangString LimeaRequiredSpace ${LANG_SIMPCHINESE} "所需空间：$0"
    LangString LimeaAvailableSpace ${LANG_ENGLISH} "Space available: $0"
    LangString LimeaAvailableSpace ${LANG_SIMPCHINESE} "可用空间：$0"
    LangString LimeaUpgrade ${LANG_ENGLISH} "Update or reinstall LimeA"
    LangString LimeaUpgrade ${LANG_SIMPCHINESE} "升级或重新安装 LimeA"
    LangString LimeaFound ${LANG_ENGLISH} "LimeA $limeaVersion was found. Select Install to update or reinstall it in the same folder."
    LangString LimeaFound ${LANG_SIMPCHINESE} "已找到 LimeA $limeaVersion。点击“安装”将在原目录升级或重新安装。"
    LangString LimeaTagline ${LANG_ENGLISH} "More than intelligence — built for companionship."
    LangString LimeaTagline ${LANG_SIMPCHINESE} "让 AI 不止于智能，更在于陪伴。"

    Function LimeaShowFolder
      nsDialogs::Create 1018
      Pop $0
      ${If} $0 == error
        StrCpy $limeaError "$(LimeaPath)"
        !insertmacro limeaStop
      ${EndIf}
      ; The install-mode page is skipped for a current-user installation.
      GetDlgItem $0 $HWNDPARENT 3 ; Back
      ShowWindow $0 ${SW_HIDE}
      ${If} $limeaRegistered != ""
        ReadRegStr $limeaVersion HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
        !insertmacro MUI_HEADER_TEXT "$(LimeaUpgrade)" "$(LimeaFound)"
        ${NSD_CreateLabel} 0 12u 100% 55u "$limeaRegistered"
        Pop $0
        Goto limeaShowLocation
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "$(LimeaLocation)" "$(LimeaChoose)"
      ${NSD_CreateGroupBox} 0 22u 100% 38u "$(LimeaFolderGroup)"
      Pop $0
      ${NSD_CreateDirRequest} 3% 37u 71% 14u "$limeaChosen"
      Pop $limeaFolderEdit
      ${NSD_CreateBrowseButton} 77% 36u 20% 16u "$(^BrowseBtn)"
      Pop $0
      ${NSD_OnClick} $0 LimeaBrowseFolder
      StrCpy $0 "—"
      !ifdef APP_64_UNPACKED_SIZE
        System::Int64Op ${APP_64_UNPACKED_SIZE} * 1024
        Pop $1
        System::Call 'shlwapi::StrFormatByteSizeW(l r1, w .r0, i ${NSIS_MAX_STRLEN}) p'
      !endif
      ${NSD_CreateLabel} 0 72u 100% 10u "$(LimeaRequiredSpace)"
      Pop $0
      ${NSD_CreateLabel} 0 85u 100% 10u ""
      Pop $limeaFreeSpaceLabel
      ${NSD_OnChange} $limeaFolderEdit LimeaFolderChanged
      Call LimeaUpdateFreeSpace
      limeaShowLocation:
      ${NSD_CreateLabel} 0 113u 100% 19u "$(LimeaTagline)"
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function LimeaBrowseFolder
      Pop $0
      ${NSD_GetText} $limeaFolderEdit $0
      nsDialogs::SelectFolderDialog "$(LimeaLocation)" "$0"
      Pop $0
      StrCmp $0 error 0 +2
      Return
      StrCpy $limeaChosen $0
      Call LimeaResolveTarget
      ${If} $limeaTarget == ""
        StrCpy $limeaTarget $limeaChosen
      ${EndIf}
      ${NSD_SetText} $limeaFolderEdit "$limeaTarget"
    FunctionEnd

    Function LimeaFolderChanged
      Pop $0
      Call LimeaUpdateFreeSpace
    FunctionEnd

    Function LimeaUpdateFreeSpace
      ${NSD_GetText} $limeaFolderEdit $0
      StrCpy $0 $0 3
      StrCpy $1 $0 2 1
      StrCpy $2 "—"
      ${If} $1 == ":\"
        System::Call 'kernel32::GetDriveTypeW(w r0) i.r1'
        ${If} $1 == 2 ; removable
        ${OrIf} $1 == 3 ; fixed
        ${OrIf} $1 == 6 ; RAM disk
          System::Call 'kernel32::GetDiskFreeSpaceExW(w r0, *l .r1, p 0, p 0) i.r3'
          ${If} $3 != 0
            System::Call 'shlwapi::StrFormatByteSizeW(l r1, w .r2, i ${NSIS_MAX_STRLEN}) p'
          ${EndIf}
        ${EndIf}
      ${EndIf}
      StrCpy $0 $2
      ${NSD_SetText} $limeaFreeSpaceLabel "$(LimeaAvailableSpace)"
    FunctionEnd

    Function LimeaLeaveFolder
      StrCmp $limeaRegistered "" +2
      Return
      ${NSD_GetText} $limeaFolderEdit $limeaChosen
      Call LimeaResolveTarget
      StrCmp $limeaError "" +3
      MessageBox MB_OK|MB_ICONEXCLAMATION "$limeaError"
      Abort
      StrCpy $INSTDIR $limeaTarget
    FunctionEnd

    ; This hidden section runs for every installation (including /S), after
    ; the user pages and before builder's section uninstalls or writes files.
    Section "-LimeA destination"
      SectionIn RO
      Push $limeaRegistered
      Call LimeaReadRegistration
      Pop $0
      StrCmp $limeaError "" 0 limeaInstallStop
      StrCmp $0 $limeaRegistered +3
      StrCpy $limeaError "$(LimeaRecord)"
      Goto limeaInstallStop
      Call LimeaResolveTarget
      StrCmp $limeaError "" 0 limeaInstallStop
      StrCpy $INSTDIR $limeaTarget
      Goto limeaInstallReady
      limeaInstallStop:
        !insertmacro limeaStop
      limeaInstallReady:
    SectionEnd
  !endif
!macroend

!macro customInstallMode
  StrCpy $isForceCurrentInstall 1
!macroend

!macro customPageAfterChangeDir
  Page custom LimeaShowFolder LimeaLeaveFolder
!macroend

!macro customInit
  ; The app requests --updated --force-run without /S. In assisted mode the
  ; stock install section automatically relaunches only for a silent update.
  ${If} ${isUpdated}
    SetSilent silent
  ${EndIf}
  Call LimeaReadRegistration
  ${If} $limeaError != ""
    !insertmacro limeaStop
  ${EndIf}
  ${If} ${isUpdated}
  ${AndIf} $limeaRegistered == ""
    StrCpy $limeaError "$(LimeaRecord)"
    !insertmacro limeaStop
  ${EndIf}
  StrCpy $limeaChosen $INSTDIR
  ${If} $limeaRegistered != ""
    Call LimeaResolveTarget
    ${If} $limeaError != ""
      !insertmacro limeaStop
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInit
  Call un.LimeaReadRegistration
  ${If} $limeaError == ""
  ${AndIf} $limeaRegistered == ""
    StrCpy $limeaError "$(LimeaRecord)"
  ${EndIf}
  ${If} $limeaError != ""
    !insertmacro limeaStop
  ${EndIf}
  StrCpy $limeaChosen $INSTDIR
!macroend

!macro customUnInstall
  ; Recheck after the uninstall mode page and before recursive removal.
  Call un.LimeaReadRegistration
  ${If} $limeaError == ""
  ${AndIf} $limeaRegistered != ""
    Call un.LimeaResolveTarget
  ${Else}
    StrCpy $limeaError "$(LimeaRecord)"
  ${EndIf}
  ${If} $limeaError != ""
    !insertmacro limeaStop
  ${EndIf}
  StrCpy $INSTDIR $limeaTarget
!macroend
