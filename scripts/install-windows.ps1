# Integra Bert Video Tools en Windows (solo usuario actual, sin admin):
#  - Clave HKCU con el ProgID y shell\open\command -> node.exe server.js "%1"
#  - Asociacion "Abrir con" para extensiones de video
#  - Acceso directo en el Escritorio (doble clic abre la app; arrastrar un
#    video encima del acceso directo se lo pasa como argumento)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Node = (Get-Command node.exe).Source
$Icon = Join-Path $Root 'assets\icon.ico'
$Desktop = [Environment]::GetFolderPath('Desktop')

# ProgID
$progId = 'Bertogim.BertVideoTools'
New-Item -Path "HKCU:\Software\Classes\$progId" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$progId" -Name '(Default)' -Value 'Bert Video Tools'
New-Item -Path "HKCU:\Software\Classes\$progId\DefaultIcon" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$progId\DefaultIcon" -Name '(Default)' -Value "`"$Icon`""
New-Item -Path "HKCU:\Software\Classes\$progId\shell\open\command" -Force | Out-Null
Set-ItemProperty -Path "HKCU:\Software\Classes\$progId\shell\open\command" -Name '(Default)' -Value "`"$Node`" `"$Root\server.js`" `"%1`""

# Asociar extensiones de video -> "Abrir con" (HKCU, sin admin)
$exts = @('.mp4', '.mkv', '.webm', '.avi', '.mov', '.wmv', '.flv', '.mpg', '.mpeg', '.m4v', '.3gp', '.ts', '.m2ts', '.ogv')
foreach ($ext in $exts) {
    $key = "HKCU:\Software\Classes\$ext\OpenWithProgids"
    New-Item -Path $key -Force | Out-Null
    Set-ItemProperty -Path $key -Name $progId -Value '' -Force
}

# Acceso directo en el Escritorio
$WshShell = New-Object -ComObject WScript.Shell
$Shortcut = $WshShell.CreateShortcut("$Desktop\Bert Video Tools.lnk")
$Shortcut.TargetPath = $Node
$Shortcut.Arguments = "`"$Root\server.js`""
$Shortcut.WorkingDirectory = $Root
$Shortcut.IconLocation = $Icon
$Shortcut.Save()

Write-Output "Listo:"
Write-Output "  - Abrir con: registrado en HKCU para $($exts -join ', ')"
Write-Output "  - Escritorio: $Desktop\Bert Video Tools.lnk (arrastra un video encima para abrirlo)"
