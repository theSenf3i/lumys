#Requires -Version 5.1
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

try {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [Console]::OutputEncoding = $utf8NoBom
    [Console]::InputEncoding = $utf8NoBom
    $OutputEncoding = $utf8NoBom
} catch {
}

$script:OfficialTitle = 'Lumyns - Another World'
$script:ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:PreviewHost = '127.0.0.1'
$script:PreviewPort = 4177
$script:PreviewUrl = "http://localhost:$($script:PreviewPort)/"
$script:ProbeUrl = "http://$($script:PreviewHost):$($script:PreviewPort)/"
$script:TrackedPorts = @(5173, 4173, 4177, 4178, 5179, 5199)
$script:TempDir = [System.IO.Path]::GetTempPath()
$script:OutLogPath = Join-Path $script:TempDir 'lumyns-preview-4177.out.log'
$script:ErrLogPath = Join-Path $script:TempDir 'lumyns-preview-4177.err.log'
$script:ProtectedNames = @(
    'powershell.exe',
    'pwsh.exe',
    'windowsterminal.exe',
    'code.exe',
    'explorer.exe',
    'chrome.exe',
    'msedge.exe',
    'firefox.exe',
    'brave.exe',
    'opera.exe',
    'vivaldi.exe'
)

function Ensure-NodePath {
    $defaultNodeDir = 'C:\Program Files\nodejs'
    if (Test-Path $defaultNodeDir) {
        $pathParts = @()
        if ($env:PATH) {
            $pathParts = $env:PATH -split ';'
        }
        $hasNodeDir = $false
        foreach ($part in $pathParts) {
            if ($part.Trim().TrimEnd('\').ToLowerInvariant() -eq $defaultNodeDir.ToLowerInvariant()) {
                $hasNodeDir = $true
                break
            }
        }
        if (-not $hasNodeDir) {
            $env:PATH = "$defaultNodeDir;$env:PATH"
        }
    }
}

function Resolve-ToolPath {
    param(
        [Parameter(Mandatory = $true)]
        [string]$CommandName,
        [Parameter(Mandatory = $true)]
        [string]$FallbackPath
    )

    $cmd = Get-Command $CommandName -ErrorAction SilentlyContinue
    if ($null -ne $cmd -and $cmd.Source) {
        return $cmd.Source
    }
    if (Test-Path $FallbackPath) {
        return $FallbackPath
    }
    return $null
}

function Get-ProcessInfoMap {
    $map = @{}
    try {
        $procs = Get-CimInstance -ClassName Win32_Process -ErrorAction Stop
        foreach ($p in $procs) {
            $map[[int]$p.ProcessId] = $p
        }
        return $map
    } catch {
        $procs = Get-Process -ErrorAction SilentlyContinue
        foreach ($p in $procs) {
            $obj = New-Object PSObject -Property @{
                ProcessId       = [int]$p.Id
                ParentProcessId = 0
                Name            = ($p.ProcessName + '.exe')
                CommandLine     = ''
            }
            $map[[int]$p.Id] = $obj
        }
        return $map
    }
}

function Get-ProtectedPidSet {
    param(
        [Parameter(Mandatory = $true)]
        [hashtable]$ProcessMap
    )

    $protected = New-Object 'System.Collections.Generic.HashSet[int]'
    [void]$protected.Add([int]$PID)
    [void]$protected.Add(0)
    [void]$protected.Add(4)

    $current = [int]$PID
    $steps = 0
    while ($steps -lt 64 -and $ProcessMap.ContainsKey($current)) {
        $parentId = [int]$ProcessMap[$current].ParentProcessId
        if ($parentId -le 0 -or $protected.Contains($parentId)) {
            break
        }
        [void]$protected.Add($parentId)
        $current = $parentId
        $steps++
    }

    return $protected
}

function Get-PortListeners {
    param(
        [Parameter(Mandatory = $true)]
        [int]$Port
    )

    $results = @()
    $seenPids = New-Object 'System.Collections.Generic.HashSet[int]'

    try {
        $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction Stop
        foreach ($c in $conns) {
            $owner = [int]$c.OwningProcess
            if (-not $seenPids.Contains($owner)) {
                [void]$seenPids.Add($owner)
                $results += New-Object PSObject -Property @{
                    LocalAddress  = $c.LocalAddress
                    LocalPort     = [int]$c.LocalPort
                    OwningProcess = $owner
                }
            }
        }
        return $results
    } catch {
        $netstatLines = & netstat.exe -ano -p TCP 2>$null
        foreach ($line in $netstatLines) {
            $trimmed = $line.Trim()
            if ($trimmed -match '^TCP\s+(\S+)\s+\S+\s+LISTENING\s+(\d+)$') {
                $localEp = $Matches[1]
                $owner = [int]$Matches[2]
                $lastColon = $localEp.LastIndexOf(':')
                if ($lastColon -ge 0) {
                    $portText = $localEp.Substring($lastColon + 1)
                    $parsedPort = 0
                    if ([int]::TryParse($portText, [ref]$parsedPort) -and $parsedPort -eq $Port) {
                        if (-not $seenPids.Contains($owner)) {
                            [void]$seenPids.Add($owner)
                            $addr = $localEp.Substring(0, $lastColon)
                            $results += New-Object PSObject -Property @{
                                LocalAddress  = $addr
                                LocalPort     = $parsedPort
                                OwningProcess = $owner
                            }
                        }
                    }
                }
            }
        }
        return $results
    }
}

function Test-TcpPortOpen {
    param(
        [Parameter(Mandatory = $true)]
        [string]$HostName,
        [Parameter(Mandatory = $true)]
        [int]$Port,
        [int]$TimeoutMs = 250
    )

    $client = $null
    try {
        $client = New-Object System.Net.Sockets.TcpClient
        $iar = $client.BeginConnect($HostName, $Port, $null, $null)
        $connected = $iar.AsyncWaitHandle.WaitOne($TimeoutMs, $false)
        if (-not $connected) {
            return $false
        }
        $client.EndConnect($iar)
        return $true
    } catch {
        return $false
    } finally {
        if ($null -ne $client) {
            try { $client.Close() } catch {}
        }
    }
}

function Get-HttpStatusAndTitleMatch {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Url,
        [int]$TimeoutMs = 1500
    )

    $resp = $null
    $reader = $null
    try {
        $req = [System.Net.HttpWebRequest]::Create($Url)
        $req.Method = 'GET'
        $req.Proxy = $null
        $req.Timeout = $TimeoutMs
        $req.ReadWriteTimeout = $TimeoutMs
        $resp = [System.Net.HttpWebResponse]$req.GetResponse()
        $code = [int]$resp.StatusCode
        $body = ''
        $stream = $resp.GetResponseStream()
        if ($null -ne $stream) {
            $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::UTF8)
            $body = $reader.ReadToEnd()
        }
        return New-Object PSObject -Property @{
            Ok       = ($code -eq 200)
            Status   = $code
            IsLumyns = ($body -match 'Lumyns\s*-\s*Another World')
        }
    } catch {
        return New-Object PSObject -Property @{
            Ok       = $false
            Status   = 0
            IsLumyns = $false
        }
    } finally {
        if ($null -ne $reader) {
            try { $reader.Close() } catch {}
        }
        if ($null -ne $resp) {
            try { $resp.Close() } catch {}
        }
    }
}

function Test-IsLumynsProcess {
    param(
        $ProcessInfo
    )

    if ($null -eq $ProcessInfo) {
        return $false
    }
    $cmdLine = [string]$ProcessInfo.CommandLine
    if (-not $cmdLine) {
        return $false
    }
    if ($cmdLine -match 'Lumyns_Launcher\.ps1') {
        return $false
    }
    return ($cmdLine -match 'Lumyns-Preview|lumyns-another-world|\\lumyns')
}

function Get-DistStatus {
    $distIndex = Join-Path $script:ProjectRoot 'dist\index.html'
    return (Test-Path $distIndex)
}

function Clear-ConsoleSafe {
    if (-not [Console]::IsOutputRedirected) {
        try {
            Clear-Host
        } catch {
        }
    }
}

function Wait-IfInteractive {
    if (-not [Console]::IsInputRedirected) {
        Write-Host ''
        $null = Read-Host 'Pressione ENTER para voltar ao menu'
    }
}

function Read-TailLines {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Path,
        [int]$Count = 10
    )

    if (-not (Test-Path $Path)) {
        return @()
    }
    try {
        return (Get-Content -Path $Path -Tail $Count -ErrorAction SilentlyContinue)
    } catch {
        return @()
    }
}

function Start-LumynsPreviewServer {
    Ensure-NodePath
    $nodeExe = Resolve-ToolPath -CommandName 'node.exe' -FallbackPath 'C:\Program Files\nodejs\node.exe'
    $npmCmd = Resolve-ToolPath -CommandName 'npm.cmd' -FallbackPath 'C:\Program Files\nodejs\npm.cmd'

    $procMap = Get-ProcessInfoMap
    $existingListeners = @(Get-PortListeners -Port $script:PreviewPort)

    if ($existingListeners.Count -gt 0) {
        $firstPid = [int]$existingListeners[0].OwningProcess
        $procInfo = $null
        if ($procMap.ContainsKey($firstPid)) {
            $procInfo = $procMap[$firstPid]
        }
        $httpProbe = Get-HttpStatusAndTitleMatch -Url $script:ProbeUrl -TimeoutMs 1500
        $isLumyns = (Test-IsLumynsProcess -ProcessInfo $procInfo) -or $httpProbe.IsLumyns

        if ($isLumyns -and $httpProbe.Ok) {
            Write-Host ''
            Write-Host "[OK] O servidor de preview de `"$($script:OfficialTitle)`" já está em execução." -ForegroundColor Green
            Write-Host "     URL local : $($script:PreviewUrl)" -ForegroundColor Cyan
            Write-Host "     URL IP    : $($script:ProbeUrl)" -ForegroundColor Cyan
            Write-Host "     PID       : $firstPid" -ForegroundColor Gray
            return New-Object PSObject -Property @{
                Success        = $true
                Pid            = $firstPid
                Url            = $script:PreviewUrl
                AlreadyRunning = $true
            }
        }

        $procName = 'desconhecido'
        if ($null -ne $procInfo -and $procInfo.Name) {
            $procName = $procInfo.Name
        }
        Write-Host ''
        Write-Host "[ERRO] A porta $($script:PreviewPort) já está ocupada por outro processo (PID $firstPid - $procName)." -ForegroundColor Red
        Write-Host '       Nenhum processo externo foi encerrado. Libere a porta antes de continuar.' -ForegroundColor Yellow
        return New-Object PSObject -Property @{
            Success        = $false
            Pid            = $firstPid
            Url            = ''
            AlreadyRunning = $false
        }
    }

    $viteBin = Join-Path $script:ProjectRoot 'node_modules\vite\bin\vite.js'
    if (-not (Test-Path $viteBin)) {
        Write-Host ''
        Write-Host '[ERRO] Dependências não encontradas (node_modules\vite\bin\vite.js ausente).' -ForegroundColor Red
        Write-Host '       Execute "npm install" na pasta do projeto antes de iniciar o preview.' -ForegroundColor Yellow
        return New-Object PSObject -Property @{
            Success        = $false
            Pid            = 0
            Url            = ''
            AlreadyRunning = $false
        }
    }

    if (-not $nodeExe) {
        Write-Host ''
        Write-Host '[ERRO] Executável node.exe não encontrado no sistema.' -ForegroundColor Red
        return New-Object PSObject -Property @{
            Success        = $false
            Pid            = 0
            Url            = ''
            AlreadyRunning = $false
        }
    }

    $distIndex = Join-Path $script:ProjectRoot 'dist\index.html'
    if (-not (Get-DistStatus)) {
        Write-Host ''
        Write-Host '[INFO] Build de produção ausente (dist\index.html não encontrado).' -ForegroundColor Yellow
        if (-not $npmCmd) {
            Write-Host '[ERRO] Executável npm.cmd não encontrado para gerar o build.' -ForegroundColor Red
            return New-Object PSObject -Property @{
                Success        = $false
                Pid            = 0
                Url            = ''
                AlreadyRunning = $false
            }
        }
        Write-Host '[INFO] Executando "npm run build"... Aguarde.' -ForegroundColor Cyan
        $buildProc = Start-Process -FilePath $npmCmd -ArgumentList 'run', 'build' -WorkingDirectory $script:ProjectRoot -NoNewWindow -Wait -PassThru
        if ($buildProc.ExitCode -ne 0 -or -not (Test-Path $distIndex)) {
            Write-Host "[ERRO] Falha no build de produção (código de saída: $($buildProc.ExitCode))." -ForegroundColor Red
            return New-Object PSObject -Property @{
                Success        = $false
                Pid            = 0
                Url            = ''
                AlreadyRunning = $false
            }
        }
        Write-Host '[OK] Build de produção concluído com sucesso.' -ForegroundColor Green
    }

    Write-Host ''
    Write-Host "[INFO] Iniciando servidor de preview de `"$($script:OfficialTitle)`" na porta $($script:PreviewPort)..." -ForegroundColor Cyan

    $quotedVite = '"' + $viteBin + '"'
    $argList = @(
        $quotedVite,
        'preview',
        '--host', $script:PreviewHost,
        '--port', "$($script:PreviewPort)",
        '--strictPort',
        '--mode', 'Lumyns-Preview'
    )

    $serverProc = Start-Process -FilePath $nodeExe `
        -ArgumentList $argList `
        -WorkingDirectory $script:ProjectRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput $script:OutLogPath `
        -RedirectStandardError $script:ErrLogPath `
        -PassThru

    $ready = $false
    for ($i = 0; $i -lt 60; $i++) {
        if ($serverProc.HasExited) {
            Write-Host "[ERRO] O servidor encerrou inesperadamente (código $($serverProc.ExitCode))." -ForegroundColor Red
            $errTail = @(Read-TailLines -Path $script:ErrLogPath -Count 8)
            foreach ($line in $errTail) {
                Write-Host "       $line" -ForegroundColor DarkRed
            }
            return New-Object PSObject -Property @{
                Success        = $false
                Pid            = 0
                Url            = ''
                AlreadyRunning = $false
            }
        }

        if (Test-TcpPortOpen -HostName $script:PreviewHost -Port $script:PreviewPort -TimeoutMs 250) {
            $probe = Get-HttpStatusAndTitleMatch -Url $script:ProbeUrl -TimeoutMs 1500
            if ($probe.Ok) {
                $ready = $true
                break
            }
        }
        Start-Sleep -Milliseconds 250
    }

    if (-not $ready) {
        Write-Host "[ERRO] Tempo limite atingido aguardando HTTP 200 em $($script:ProbeUrl)." -ForegroundColor Red
        Write-Host "       Logs em: $($script:ErrLogPath)" -ForegroundColor Yellow
        return New-Object PSObject -Property @{
            Success        = $false
            Pid            = $serverProc.Id
            Url            = ''
            AlreadyRunning = $false
        }
    }

    Write-Host '[OK] Servidor de preview ativo e respondendo HTTP 200.' -ForegroundColor Green
    Write-Host "     URL local : $($script:PreviewUrl)" -ForegroundColor Cyan
    Write-Host "     URL IP    : $($script:ProbeUrl)" -ForegroundColor Cyan
    Write-Host "     PID       : $($serverProc.Id)" -ForegroundColor Gray

    return New-Object PSObject -Property @{
        Success        = $true
        Pid            = [int]$serverProc.Id
        Url            = $script:PreviewUrl
        AlreadyRunning = $false
    }
}

function Open-LumynsInBrowser {
    $res = Start-LumynsPreviewServer
    if (-not $res.Success) {
        Write-Host '[ERRO] Não foi possível abrir o navegador porque o servidor não está ativo.' -ForegroundColor Red
        return
    }

    $probe = Get-HttpStatusAndTitleMatch -Url $script:ProbeUrl -TimeoutMs 1500
    if (-not $probe.Ok) {
        Write-Host '[ERRO] O servidor não respondeu HTTP 200 antes da abertura do navegador.' -ForegroundColor Red
        return
    }

    Start-Process $script:PreviewUrl | Out-Null
    Write-Host "[OK] Navegador padrão aberto em: $($script:PreviewUrl)" -ForegroundColor Green
}

function Stop-AllLumynsServers {
    Write-Host ''
    Write-Host '[INFO] Verificando portas e processos do Lumyns para encerramento seguro...' -ForegroundColor Cyan

    $procMap = Get-ProcessInfoMap
    $protectedPids = Get-ProtectedPidSet -ProcessMap $procMap
    $targetPids = New-Object 'System.Collections.Generic.HashSet[int]'

    foreach ($port in $script:TrackedPorts) {
        $listeners = @(Get-PortListeners -Port $port)
        foreach ($l in $listeners) {
            $ownerPid = [int]$l.OwningProcess
            if ($ownerPid -le 4 -or $protectedPids.Contains($ownerPid)) {
                continue
            }
            $info = $null
            if ($procMap.ContainsKey($ownerPid)) {
                $info = $procMap[$ownerPid]
            }
            $nameLower = ''
            if ($null -ne $info -and $info.Name) {
                $nameLower = ([string]$info.Name).ToLowerInvariant()
            }
            $cmdLine = ''
            if ($null -ne $info -and $info.CommandLine) {
                $cmdLine = [string]$info.CommandLine
            }
            if ($cmdLine -match 'Lumyns_Launcher\.ps1') {
                continue
            }
            if ($script:ProtectedNames -contains $nameLower) {
                continue
            }
            [void]$targetPids.Add($ownerPid)
        }
    }

    $allowedTargetNames = @('node.exe', 'esbuild.exe', 'cmd.exe')
    foreach ($entry in $procMap.GetEnumerator()) {
        $procId = [int]$entry.Key
        if ($protectedPids.Contains($procId)) {
            continue
        }
        $info = $entry.Value
        $nameLower = ''
        if ($info.Name) {
            $nameLower = ([string]$info.Name).ToLowerInvariant()
        }
        if ($allowedTargetNames -notcontains $nameLower) {
            continue
        }
        if (Test-IsLumynsProcess -ProcessInfo $info) {
            [void]$targetPids.Add($procId)
        }
    }

    $childNames = @('node.exe', 'esbuild.exe', 'cmd.exe', 'conhost.exe')
    for ($pass = 0; $pass -lt 2; $pass++) {
        $added = @()
        foreach ($entry in $procMap.GetEnumerator()) {
            $procId = [int]$entry.Key
            if ($protectedPids.Contains($procId) -or $targetPids.Contains($procId)) {
                continue
            }
            $info = $entry.Value
            $parentId = [int]$info.ParentProcessId
            if (-not $targetPids.Contains($parentId)) {
                continue
            }
            $cmdLine = [string]$info.CommandLine
            if ($cmdLine -match 'Lumyns_Launcher\.ps1') {
                continue
            }
            $nameLower = ''
            if ($info.Name) {
                $nameLower = ([string]$info.Name).ToLowerInvariant()
            }
            if ($childNames -contains $nameLower) {
                $added += $procId
            }
        }
        foreach ($a in $added) {
            [void]$targetPids.Add($a)
        }
    }

    if ($targetPids.Count -eq 0) {
        Write-Host '[INFO] Nenhum servidor ou processo ativo do Lumyns foi encontrado.' -ForegroundColor Yellow
    } else {
        foreach ($targetPid in $targetPids) {
            $stillAlive = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
            if ($null -eq $stillAlive) {
                continue
            }
            $name = 'processo'
            if ($procMap.ContainsKey($targetPid) -and $procMap[$targetPid].Name) {
                $name = $procMap[$targetPid].Name
            }
            try {
                Stop-Process -Id $targetPid -Force -ErrorAction Stop
                Write-Host "[OK] Processo encerrado: PID $targetPid ($name)" -ForegroundColor Green
            } catch {
                if (Get-Process -Id $targetPid -ErrorAction SilentlyContinue) {
                    Write-Host "[AVISO] Não foi possível encerrar PID $targetPid ($name): $($_.Exception.Message)" -ForegroundColor Yellow
                }
            }
        }
    }

    $allFree = $false
    for ($i = 0; $i -lt 15; $i++) {
        $busyCount = 0
        foreach ($port in $script:TrackedPorts) {
            $listeners = @(Get-PortListeners -Port $port)
            if ($listeners.Count -gt 0) {
                $busyCount++
            }
        }
        if ($busyCount -eq 0) {
            $allFree = $true
            break
        }
        Start-Sleep -Milliseconds 200
    }

    Write-Host ''
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor DarkCyan
    Write-Host '| Relatório das portas monitoradas                             |' -ForegroundColor DarkCyan
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor DarkCyan
    $finalMap = Get-ProcessInfoMap
    $remainingBusy = 0
    foreach ($port in $script:TrackedPorts) {
        $listeners = @(Get-PortListeners -Port $port)
        if ($listeners.Count -eq 0) {
            Write-Host ("| Porta {0,-5} : LIVRE                                          |" -f $port) -ForegroundColor Green
        } else {
            $remainingBusy++
            $ownerPid = [int]$listeners[0].OwningProcess
            $pName = 'desconhecido'
            if ($finalMap.ContainsKey($ownerPid) -and $finalMap[$ownerPid].Name) {
                $pName = $finalMap[$ownerPid].Name
            }
            Write-Host ("| Porta {0,-5} : EM USO (PID {1} - {2})" -f $port, $ownerPid, $pName) -ForegroundColor Red
        }
    }
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor DarkCyan

    if ($allFree -and $remainingBusy -eq 0) {
        Write-Host '[OK] Todas as 6 portas (5173, 4173, 4177, 4178, 5179, 5199) estão livres.' -ForegroundColor Green
    } else {
        Write-Host "[AVISO] Ainda existem $remainingBusy porta(s) ocupada(s)." -ForegroundColor Yellow
    }
}

function Show-StatusReport {
    $procMap = Get-ProcessInfoMap
    $distOk = Get-DistStatus
    $distText = 'Ausente (será gerado automaticamente ao iniciar)'
    $distColor = 'Yellow'
    if ($distOk) {
        $distText = 'Pronto (dist\index.html)'
        $distColor = 'Green'
    }

    Write-Host ''
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor Cyan
    Write-Host '| Status Atual - Lumyns - Another World                        |' -ForegroundColor Cyan
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor Cyan
    Write-Host "| Build de produção : $distText" -ForegroundColor $distColor

    $previewPid = 0
    foreach ($port in $script:TrackedPorts) {
        $listeners = @(Get-PortListeners -Port $port)
        if ($listeners.Count -eq 0) {
            Write-Host ("| Porta {0,-5}       : LIVRE" -f $port) -ForegroundColor Gray
        } else {
            $ownerPid = [int]$listeners[0].OwningProcess
            $pName = 'desconhecido'
            $tag = ''
            if ($procMap.ContainsKey($ownerPid)) {
                if ($procMap[$ownerPid].Name) {
                    $pName = $procMap[$ownerPid].Name
                }
                if (Test-IsLumynsProcess -ProcessInfo $procMap[$ownerPid]) {
                    $tag = ' [Lumyns]'
                }
            }
            if ($port -eq $script:PreviewPort) {
                $previewPid = $ownerPid
            }
            Write-Host ("| Porta {0,-5}       : EM USO (PID {1} - {2}){3}" -f $port, $ownerPid, $pName, $tag) -ForegroundColor Green
        }
    }

    if ($previewPid -gt 0) {
        $probe = Get-HttpStatusAndTitleMatch -Url $script:ProbeUrl -TimeoutMs 1000
        if ($probe.Ok) {
            Write-Host "| Servidor Preview  : ATIVO | $($script:PreviewUrl) | PID $previewPid" -ForegroundColor Green
        } else {
            Write-Host "| Servidor Preview  : PORTA OCUPADA (PID $previewPid, sem HTTP 200)" -ForegroundColor Yellow
        }
    } else {
        Write-Host '| Servidor Preview  : INATIVO' -ForegroundColor Yellow
    }
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor Cyan
}

function Show-MenuHeader {
    $distState = 'Ausente'
    if (Get-DistStatus) {
        $distState = 'Pronto'
    }
    $previewListeners = @(Get-PortListeners -Port $script:PreviewPort)
    $serverState = 'INATIVO'
    $serverColor = 'Yellow'
    if ($previewListeners.Count -gt 0) {
        $serverState = "ATIVO (PID $($previewListeners[0].OwningProcess) | $($script:PreviewUrl))"
        $serverColor = 'Green'
    }

    Write-Host '+==============================================================+' -ForegroundColor Cyan
    Write-Host '|                   Lumyns - Another World                     |' -ForegroundColor White
    Write-Host '|            Inicializador Oficial de Preview (Windows)        |' -ForegroundColor Cyan
    Write-Host '+==============================================================+' -ForegroundColor Cyan
    Write-Host "  Servidor ($($script:PreviewPort)) : $serverState" -ForegroundColor $serverColor
    Write-Host "  Build (dist)    : $distState" -ForegroundColor Gray
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor DarkCyan
    Write-Host '  [1] Iniciar servidor de preview (auto-build se necessário)' -ForegroundColor White
    Write-Host '  [2] Abrir "Lumyns - Another World" no navegador padrão' -ForegroundColor White
    Write-Host '  [3] Encerrar todas as portas e servidores do Lumyns' -ForegroundColor White
    Write-Host '  [4] Atualizar status das portas e servidor' -ForegroundColor White
    Write-Host '  [0] Sair' -ForegroundColor Gray
    Write-Host '+--------------------------------------------------------------+' -ForegroundColor DarkCyan
}

while ($true) {
    Clear-ConsoleSafe
    Show-MenuHeader
    $choice = Read-Host 'Digite a opção desejada'
    if ($null -eq $choice) {
        break
    }

    $trimmed = $choice.Trim()
    switch ($trimmed) {
        '1' {
            $null = Start-LumynsPreviewServer
            Wait-IfInteractive
        }
        '2' {
            Open-LumynsInBrowser
            Wait-IfInteractive
        }
        '3' {
            Stop-AllLumynsServers
            Wait-IfInteractive
        }
        '4' {
            Show-StatusReport
            Wait-IfInteractive
        }
        '0' {
            Write-Host ''
            Write-Host "Encerrando inicializador de `"$($script:OfficialTitle)`"." -ForegroundColor Cyan
            exit 0
        }
        default {
            Write-Host ''
            Write-Host "[AVISO] Opção inválida: `"$trimmed`". Escolha entre 1, 2, 3, 4 ou 0." -ForegroundColor Yellow
            Wait-IfInteractive
        }
    }
}

exit 0
