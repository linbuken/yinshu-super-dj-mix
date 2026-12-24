; 音术 Super DJ Mix 安装器自定义脚本
; 由 package.json -> build.nsis.include 引入（electron-builder）
; 目的：把「装不上」的高频原因在安装前逐条拦下，并给出可执行的中文提示。

!include "LogicLib.nsh"
!include "FileFunc.nsh"

; ---------------------------------------------------------------------------
; 安装前检查（customInit：在 initMultiUser 之后执行，此时 $INSTDIR 已就绪）
; ---------------------------------------------------------------------------
!macro customInit
  ; 1) Windows 版本：Electron 37 需要 Windows 10 1809（build 17763）及以上
  ReadRegStr $R8 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" CurrentBuildNumber
  ${If} $R8 == ""
    ReadRegStr $R8 HKLM "SOFTWARE\Microsoft\Windows NT\CurrentVersion" CurrentBuild
  ${EndIf}
  ${If} $R8 != ""
    ${If} $R8 < 17763
      ${IfNot} ${Silent}
        MessageBox MB_ICONSTOP|MB_OK "此版本需要 Windows 10 1809 或更高版本。$\r$\n当前系统内部版本号：$R8"
      ${EndIf}
      Quit
    ${EndIf}
  ${EndIf}

  ; 2) 磁盘空间：解压峰值约 2 GB（先解到临时目录再复制），留 3 GB 余量
  ${DriveSpace} "$INSTDIR" "/D=F /S=M" $R7
  ${If} $R7 != ""
    ${If} $R7 < 3000
      ${IfNot} ${Silent}
        MessageBox MB_ICONSTOP|MB_OK "安装盘至少需要 3 GB 可用空间。$\r$\n当前可用：$R7 MB"
      ${EndIf}
      Quit
    ${EndIf}
  ${EndIf}

  ; 旧版本进程由 electron-builder 内置 CHECK_APP_RUNNING 统一结束，
  ; 这里不再提前调用 nsExec/taskkill，避免在临时目录初始化阶段额外触发插件解压。
!macroend

; ---------------------------------------------------------------------------
; 安装完成后：写入一份安装信息
; 是否自动启动由 electron-builder 完成页（nsis.runAfterFinish=true 默认勾选）控制；
; 静默更新安装由更新器传入 --force-run，安装完成后会自动重新打开软件。
; ---------------------------------------------------------------------------
!macro customInstall
  FileOpen $0 "$INSTDIR\install-info.txt" w
  FileWrite $0 "音术 Super DJ Mix$\r$\n安装目录：$INSTDIR$\r$\n自检命令：YinshuSuperDJMix.exe --smoke$\r$\n（自检结果写入 %APPDATA%\YinshuDJ\smoke-result.json）$\r$\n"
  FileClose $0
!macroend
