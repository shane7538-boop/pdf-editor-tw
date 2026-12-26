# PWD-Editor：安裝「傳送到」捷徑與 .pdf 檔案關聯（目前使用者，不需管理員）
# 移除請執行 uninstall-sendto.ps1
$ErrorActionPreference = 'Stop'
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$candidates = @(
  (Join-Path (Split-Path -Parent $scriptDir) 'PWD-Editor.exe'),
  (Join-Path $scriptDir 'PWD-Editor.exe'),
  (Join-Path (Split-Path -Parent $scriptDir) 'PDF-Editor-TW.exe'),
  (Join-Path $scriptDir 'PDF-Editor-TW.exe')
)
$exe = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) { Write-Host '找不到 PWD-Editor.exe，請確認腳本位於程式資料夾的 scripts 子資料夾。'; exit 1 }

# 1) 傳送到捷徑
$sendTo = [Environment]::GetFolderPath('SendTo')
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $sendTo 'PWD-Editor.lnk'))
$shortcut.TargetPath = $exe
$shortcut.WorkingDirectory = Split-Path -Parent $exe
$shortcut.Description = '用 PWD-Editor 開啟'
$shortcut.Save()
Write-Host "已建立傳送到捷徑：$sendTo\PWD-Editor.lnk"

# 2) .pdf 檔案關聯（HKCU，不需管理員）
$progId = 'PDFEditorTW.pdf'
New-Item -Path "HKCU:\Software\Classes\$progId" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$progId" -Name '(default)' -Value 'PDF 文件（PWD-Editor）'
New-Item -Path "HKCU:\Software\Classes\$progId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$progId\shell\open\command" -Name '(default)' -Value "`"$exe`" `"%1`""
New-Item -Path 'HKCU:\Software\Classes\.pdf\OpenWithProgids' -Force | Out-Null
New-ItemProperty -Path 'HKCU:\Software\Classes\.pdf\OpenWithProgids' -Name $progId -Value '' -Force | Out-Null
Write-Host '已註冊 .pdf 檔案關聯（右鍵「開啟檔案」可選 PWD-Editor）。'
Write-Host '完成。'
