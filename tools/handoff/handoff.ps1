param(
    [ValidateSet('push', 'pull', 'sync', 'status')]
    [string]$Action = 'status',
    [string]$Message = '',
    [string]$RepoPath = '',
    [switch]$NonInteractive,
    [switch]$ConfirmPush
)

$ErrorActionPreference = 'Continue'
try {
    [Console]::InputEncoding = [System.Text.Encoding]::UTF8
    [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
} catch {
}
$OutputEncoding = [System.Text.Encoding]::UTF8

function Write-Info([string]$Text) {
    Write-Host $Text -ForegroundColor Cyan
}

function Write-Ok([string]$Text) {
    Write-Host $Text -ForegroundColor Green
}

function Write-Warn([string]$Text) {
    Write-Host $Text -ForegroundColor Yellow
}

function Write-Err([string]$Text) {
    Write-Host $Text -ForegroundColor Red
}

function Get-PorcelainChanges {
    $raw = git -c core.quotepath=false status --porcelain
    if ($LASTEXITCODE -ne 0) {
        return @()
    }
    return @($raw | Where-Object { $_ -and $_.Trim() -ne '' })
}

function Test-ForbiddenFile([string]$RelativePath) {
    $norm = $RelativePath.Replace('\', '/')
    if ($norm -match '(^|/)\.env\.example$') {
        return $false
    }
    $patterns = @(
        '(^|/)\.env($|\.)',
        '(^|/)\.dev\.vars($|\.)',
        '(^|/)gha-creds-.*\.json$',
        '\.(pem|key|p12|pfx|jks)$',
        '(^|/)id_(rsa|ed25519)$',
        '(^|/)credentials\.json$',
        '(^|/)service-account.*\.json$'
    )
    foreach ($pattern in $patterns) {
        if ($norm -match $pattern) {
            return $true
        }
    }
    return $false
}

function Invoke-GitCommitUtf8([string]$CommitMessage) {
    $tmpFile = [System.IO.Path]::GetTempFileName()
    try {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($tmpFile, $CommitMessage, $utf8NoBom)
        git commit -F $tmpFile | Out-Host
        $exitCode = $LASTEXITCODE
        return [int]$exitCode
    } finally {
        if (Test-Path $tmpFile) {
            Remove-Item -Path $tmpFile -Force -ErrorAction SilentlyContinue
        }
    }
}

$gitCmd = Get-Command git -ErrorAction SilentlyContinue
if (-not $gitCmd) {
    Write-Err '[LỖI] Không tìm thấy Git trên máy. Hãy cài Git for Windows trước.'
    exit 1
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if ($RepoPath -and $RepoPath.Trim() -ne '') {
    $trimmedRepo = $RepoPath.Trim()
    if (-not (Test-Path -LiteralPath $trimmedRepo)) {
        Write-Err "[LỖI] Không tìm thấy thư mục dự án: '$trimmedRepo'."
        exit 1
    }
    $repoRoot = (Resolve-Path -LiteralPath $trimmedRepo).Path
} else {
    $repoRoot = (Resolve-Path (Join-Path $scriptDir '..\..')).Path
}

Push-Location $repoRoot
try {
    $inside = (git rev-parse --is-inside-work-tree 2>$null)
    if ($LASTEXITCODE -ne 0 -or ($inside -as [string]).Trim() -ne 'true') {
        Write-Err "[LỖI] Thư mục '$repoRoot' không phải là một kho Git hợp lệ."
        exit 1
    }

    Write-Host '============================================================'
    Write-Info "Kho Git : $repoRoot"

    if ($Action -eq 'status') {
        $branchRaw = git rev-parse --abbrev-ref HEAD 2>$null
        $branch = if ($branchRaw) { ($branchRaw -as [string]).Trim() } else { '(chưa xác định)' }
        Write-Info "Nhánh   : $branch"
        Write-Host '============================================================'
        git fetch origin dev 2>&1 | Out-Null
        git -c core.quotepath=false status -s
        git show-ref --verify --quiet refs/remotes/origin/dev
        if ($LASTEXITCODE -eq 0) {
            $behind = (git rev-list --count HEAD..origin/dev 2>$null)
            $ahead = (git rev-list --count origin/dev..HEAD 2>$null)
            if ($LASTEXITCODE -eq 0) {
                Write-Host "So với origin/dev: mới hơn $ahead commit | chậm hơn $behind commit"
            }
        }
        exit 0
    }

    if ($Action -eq 'push') {
        $branchRaw = git rev-parse --abbrev-ref HEAD 2>$null
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Không xác định được nhánh Git hiện tại.'
            exit 1
        }
        $branch = ($branchRaw -as [string]).Trim()
        Write-Info "Nhánh   : $branch"
        Write-Host '============================================================'

        if ($branch -eq 'main' -or $branch -eq 'master') {
            Write-Err "[CHẶN AN TOÀN] Đang ở nhánh '$branch' (nhánh website production)!"
            Write-Warn "Script này CHỈ cho phép đẩy code bàn giao lên nhánh 'dev'."
            Write-Host 'Cách xử lý:'
            Write-Host '  - Nếu chưa có chỉnh sửa mới: chạy pull-dev.bat để tự chuyển sang nhánh dev.'
            Write-Host '  - Nếu đã lỡ sửa file trên main: mở Antigravity App và nhắn:'
            Write-Host '    "Chuyển các thay đổi hiện tại sang nhánh dev an toàn giúp tôi"'
            exit 1
        }

        if ($branch -ne 'dev') {
            Write-Err "[CHẶN AN TOÀN] Nhánh hiện tại là '$branch', không phải 'dev'."
            Write-Warn "Hãy chuyển về nhánh 'dev' trước khi chạy push-dev.bat."
            exit 1
        }

        $changes = @(Get-PorcelainChanges)
        if ($changes.Count -gt 0) {
            Write-Host ''
            Write-Info 'Các file có thay đổi:'
            git -c core.quotepath=false status -s
            Write-Host ''
            Write-Warn '[LƯU Ý BẢO MẬT] Repo đang Public - KHÔNG ghi mật khẩu, API key hay thông tin nhạy cảm!'

            $commitMsg = $Message.Trim()
            if (-not $commitMsg -and -not $NonInteractive) {
                $userInput = Read-Host 'Nhập ghi chú bàn giao ngắn (bấm Enter để dùng mặc định)'
                if ($null -ne $userInput) {
                    $commitMsg = $userInput.Trim()
                }
            }
            if (-not $commitMsg) {
                $timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm'
                $commitMsg = "WIP handoff $timestamp (laptop)"
            }

            Write-Info 'Đang gom file thay đổi (git add -A)...'
            git add -A
            if ($LASTEXITCODE -ne 0) {
                Write-Err '[LỖI] git add thất bại.'
                exit 1
            }

            $stagedFiles = @(git -c core.quotepath=false diff --cached --name-only | Where-Object { $_ -and $_.Trim() -ne '' })
            $blocked = @()
            foreach ($file in $stagedFiles) {
                if (Test-ForbiddenFile $file) {
                    $blocked += $file
                }
            }
            if ($blocked.Count -gt 0) {
                git reset | Out-Null
                Write-Err '[CHẶN BẢO MẬT] Phát hiện file nhạy cảm không được phép đẩy lên GitHub:'
                foreach ($b in $blocked) {
                    Write-Err "  - $b"
                }
                Write-Warn 'Đã hủy gom file (git reset). Hãy kiểm tra .gitignore hoặc xóa file nhạy cảm trước khi đẩy.'
                exit 1
            }

            Write-Info "Đang tạo commit: $commitMsg"
            $commitExit = Invoke-GitCommitUtf8 $commitMsg
            if ($commitExit -ne 0) {
                Write-Err '[LỖI] git commit thất bại. Kiểm tra cấu hình git user.name và user.email.'
                exit 1
            }
        } else {
            Write-Info 'Không có file sửa dở mới chưa commit. Kiểm tra commit chờ đẩy...'
        }

        Write-Info 'Đang kiểm tra trạng thái nhánh dev trên GitHub...'
        git fetch origin dev 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            git show-ref --verify --quiet refs/remotes/origin/dev
            if ($LASTEXITCODE -eq 0) {
                $behindStr = (git rev-list --count HEAD..origin/dev 2>$null)
                $aheadStr = (git rev-list --count origin/dev..HEAD 2>$null)
                $behind = 0
                $ahead = 0
                [void][int]::TryParse(($behindStr -as [string]).Trim(), [ref]$behind)
                [void][int]::TryParse(($aheadStr -as [string]).Trim(), [ref]$ahead)

                if ($behind -gt 0) {
                    Write-Warn "[CẢNH BÁO] Nhánh 'dev' trên GitHub đang có $behind commit mới hơn (từ bản Web hoặc máy khác)."
                    Write-Host 'Script không tự ghi đè để bảo vệ code. Hãy mở PowerShell/Antigravity App và chạy:'
                    Write-Host '  git pull --rebase origin dev'
                    Write-Host 'Sau đó chạy lại push-dev.bat.'
                    exit 1
                }

                if ($ahead -eq 0 -and $changes.Count -eq 0) {
                    Write-Ok "[OK] Nhánh 'dev' đã đồng bộ sẵn với GitHub, không có thay đổi mới để đẩy."
                    exit 0
                }
            }
        }

        Write-Info 'Đang đẩy lên GitHub (git push -u origin dev)...'
        git push -u origin dev
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Đẩy code lên GitHub thất bại.'
            Write-Warn 'Kiểm tra kết nối mạng hoặc đăng nhập GitHub tài khoản antinpharma.'
            exit 1
        }

        Write-Host ''
        Write-Ok "[THÀNH CÔNG] Đã đẩy nhánh 'dev' lên GitHub!"
        Write-Host 'Commit mới nhất:'
        git log -n 1 --oneline
        Write-Host ''
        Write-Info 'Tiếp theo: sang Antigravity Web và nhắn -> "Nhận ca trên nhánh dev"'
        exit 0
    }

    if ($Action -eq 'pull') {
        $branchRaw = git rev-parse --abbrev-ref HEAD 2>$null
        $branch = if ($branchRaw) { ($branchRaw -as [string]).Trim() } else { '(chưa xác định)' }
        Write-Info "Nhánh   : $branch"
        Write-Host '============================================================'

        $changes = @(Get-PorcelainChanges)
        if ($changes.Count -gt 0) {
            Write-Err '[DỪNG AN TOÀN] Máy đang có thay đổi chưa commit:'
            git -c core.quotepath=false status -s
            Write-Host ''
            Write-Warn 'Hãy chạy push-dev.bat trước (hoặc lưu/stash thay đổi) rồi mới chạy pull-dev.bat để tránh mất code.'
            exit 1
        }

        Write-Info 'Đang kiểm tra cập nhật từ GitHub (git fetch origin)...'
        git fetch origin
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Không thể kết nối GitHub (git fetch thất bại).'
            exit 1
        }

        git show-ref --verify --quiet refs/remotes/origin/dev
        if ($LASTEXITCODE -ne 0) {
            Write-Err "[LỖI] Không tìm thấy nhánh 'origin/dev' trên GitHub."
            exit 1
        }

        git show-ref --verify --quiet refs/heads/dev
        if ($LASTEXITCODE -ne 0) {
            Write-Info "Lần đầu sử dụng: đang tạo nhánh 'dev' từ 'origin/dev'..."
            git checkout -b dev origin/dev
            if ($LASTEXITCODE -ne 0) {
                Write-Err "[LỖI] Không thể tạo nhánh 'dev'."
                exit 1
            }
        } elseif ($branch -ne 'dev') {
            Write-Info "Đang chuyển từ nhánh '$branch' sang nhánh 'dev'..."
            git checkout dev
            if ($LASTEXITCODE -ne 0) {
                Write-Err "[LỖI] Không thể chuyển sang nhánh 'dev'."
                exit 1
            }
        }

        Write-Info 'Đang kéo bản mới nhất (git pull --ff-only origin dev)...'
        git pull --ff-only origin dev
        if ($LASTEXITCODE -ne 0) {
            Write-Err "[CẢNH BÁO] Không thể tự kéo nhanh (fast-forward) vì nhánh 'dev' trên máy và trên GitHub đã rẽ nhánh khác nhau."
            Write-Warn 'Hãy mở Antigravity App và nhắn: "Chạy git pull --rebase origin dev và xử lý xung đột an toàn giúp tôi".'
            exit 1
        }

        Write-Host ''
        Write-Ok "[THÀNH CÔNG] Đã cập nhật nhánh 'dev' mới nhất từ GitHub!"
        Write-Host ''
        Write-Info '5 commit gần nhất trên nhánh dev:'
        git log -n 5 --oneline

        $handoffFile = Join-Path $repoRoot 'HANDOFF.md'
        if (Test-Path $handoffFile) {
            Write-Host ''
            Write-Info '--- Nội dung HANDOFF.md ---'
            Get-Content -Path $handoffFile -Encoding UTF8
            Write-Info '---------------------------'
        }

        Write-Host ''
        Write-Info 'Tiếp theo: mở Antigravity App và nhắn -> "Nhận ca trên nhánh dev"'
        exit 0
    }

    if ($Action -eq 'sync') {
        $branchRaw = git rev-parse --abbrev-ref HEAD 2>$null
        if ($LASTEXITCODE -ne 0 -or -not $branchRaw) {
            Write-Err '[LỖI] Không xác định được nhánh Git hiện tại.'
            exit 1
        }
        $branch = ($branchRaw -as [string]).Trim()
        Write-Info "Nhánh   : $branch"
        Write-Host '============================================================'

        $changes = @(Get-PorcelainChanges)
        if ($branch -ne 'dev') {
            if ($changes.Count -gt 0) {
                Write-Err "[CHẶN AN TOÀN] Đang ở nhánh '$branch' và có thay đổi chưa commit:"
                git -c core.quotepath=false status -s
                Write-Host ''
                Write-Warn "Script sẽ KHÔNG tự chuyển nhánh hoặc commit file trên '$branch' (đặc biệt để bảo vệ main/master)."
                Write-Host 'Cách xử lý: mở Antigravity App và nhắn:'
                Write-Host '  "Chuyển các thay đổi hiện tại sang nhánh dev an toàn giúp tôi"'
                exit 1
            }

            Write-Info "Đang ở nhánh '$branch' (thư mục sạch). Đang kiểm tra nhánh 'dev' trên GitHub..."
            git fetch origin
            if ($LASTEXITCODE -ne 0) {
                Write-Err '[LỖI] Không thể kết nối GitHub (git fetch thất bại).'
                exit 1
            }

            git show-ref --verify --quiet refs/remotes/origin/dev
            if ($LASTEXITCODE -ne 0) {
                Write-Err "[LỖI] Không tìm thấy nhánh 'origin/dev' trên GitHub."
                exit 1
            }

            git show-ref --verify --quiet refs/heads/dev
            if ($LASTEXITCODE -ne 0) {
                Write-Info "Lần đầu sử dụng: đang tạo nhánh 'dev' từ 'origin/dev'..."
                git checkout -b dev origin/dev
                if ($LASTEXITCODE -ne 0) {
                    Write-Err "[LỖI] Không thể tạo nhánh 'dev'."
                    exit 1
                }
            } else {
                Write-Info "Đang chuyển từ nhánh '$branch' sang nhánh 'dev'..."
                git checkout dev
                if ($LASTEXITCODE -ne 0) {
                    Write-Err "[LỖI] Không thể chuyển sang nhánh 'dev'."
                    exit 1
                }
            }
            $branch = 'dev'
        }

        Write-Info 'Đang kiểm tra trạng thái nhánh dev trên GitHub (git fetch origin dev)...'
        git fetch origin dev 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Không thể kết nối GitHub (git fetch origin dev thất bại). Kiểm tra mạng hoặc đăng nhập GitHub.'
            exit 1
        }

        git show-ref --verify --quiet refs/remotes/origin/dev
        if ($LASTEXITCODE -ne 0) {
            Write-Err "[LỖI] Không tìm thấy nhánh 'origin/dev' trên GitHub."
            exit 1
        }

        $changes = @(Get-PorcelainChanges)
        $behindStr = (git rev-list --count HEAD..origin/dev 2>$null)
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Không thể so sánh số commit phía sau origin/dev.'
            exit 1
        }
        $aheadStr = (git rev-list --count origin/dev..HEAD 2>$null)
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Không thể so sánh số commit phía trước origin/dev.'
            exit 1
        }
        $behind = 0
        $ahead = 0
        [void][int]::TryParse(($behindStr -as [string]).Trim(), [ref]$behind)
        [void][int]::TryParse(($aheadStr -as [string]).Trim(), [ref]$ahead)

        $hasLocalWork = ($changes.Count -gt 0 -or $ahead -gt 0)
        $hasRemoteWork = ($behind -gt 0)

        Write-Host "Trạng thái: sửa chưa commit = $($changes.Count) | commit chờ đẩy = $ahead | commit mới trên GitHub = $behind"
        Write-Host ''

        # Trường hợp 4: Cả 2 bên đều có thay đổi -> dừng an toàn
        if ($hasLocalWork -and $hasRemoteWork) {
            Write-Err '[DỪNG AN TOÀN] Cả laptop lẫn GitHub (bản Web) đều có thay đổi mới trên nhánh dev!'
            Write-Warn 'Script không tự ghi đè hoặc gộp để tránh xung đột/mất code.'
            Write-Host ''
            Write-Info "Commit mới trên GitHub ($behind):"
            git log --oneline HEAD..origin/dev
            if ($ahead -gt 0) {
                Write-Host ''
                Write-Info "Commit chờ đẩy trên máy ($ahead):"
                git log --oneline origin/dev..HEAD
            }
            if ($changes.Count -gt 0) {
                Write-Host ''
                Write-Info 'File sửa chưa commit trên máy:'
                git -c core.quotepath=false status -s
            }
            Write-Host ''
            Write-Warn 'Cách xử lý: mở Antigravity App và nhắn:'
            Write-Host '  "Kiểm tra xung đột và chạy git pull --rebase origin dev an toàn giúp tôi"'
            exit 1
        }

        # Trường hợp 3: Hai bên đã khớp hoàn toàn
        if (-not $hasLocalWork -and -not $hasRemoteWork) {
            Write-Ok "[OK] Nhánh 'dev' trên máy và trên GitHub đã đồng bộ sẵn, không có thay đổi mới."
            Write-Host 'Commit mới nhất:'
            git log -n 1 --oneline
            exit 0
        }

        # Trường hợp 1: Chỉ GitHub có code mới, máy sạch -> tự kéo về
        if (-not $hasLocalWork -and $hasRemoteWork) {
            Write-Info "Phát hiện $behind commit mới trên GitHub (máy không có thay đổi dở). Đang kéo về..."
            git pull --ff-only origin dev
            if ($LASTEXITCODE -ne 0) {
                Write-Err "[CẢNH BÁO] Không thể tự kéo nhanh (fast-forward) từ origin/dev."
                Write-Warn 'Hãy mở Antigravity App và nhắn: "Chạy git pull --rebase origin dev và xử lý xung đột an toàn giúp tôi".'
                exit 1
            }

            Write-Host ''
            Write-Ok "[THÀNH CÔNG] Đã kéo $behind commit mới nhất về nhánh 'dev'!"
            Write-Host ''
            Write-Info '5 commit gần nhất trên nhánh dev:'
            git log -n 5 --oneline

            $handoffFile = Join-Path $repoRoot 'HANDOFF.md'
            if (Test-Path $handoffFile) {
                Write-Host ''
                Write-Info '--- Nội dung HANDOFF.md ---'
                Get-Content -Path $handoffFile -Encoding UTF8
                Write-Info '---------------------------'
            }

            Write-Host ''
            Write-Info 'Tiếp theo: mở Antigravity App và nhắn -> "Nhận ca trên nhánh dev"'
            exit 0
        }

        # Trường hợp 2: Chỉ laptop có thay đổi -> xác nhận Y/N rồi đẩy lên
        $branchCheckRaw = git rev-parse --abbrev-ref HEAD 2>$null
        $branchCheck = if ($branchCheckRaw) { ($branchCheckRaw -as [string]).Trim() } else { '' }
        if ($branchCheck -ne 'dev') {
            Write-Err "[CHẶN AN TOÀN] Nhánh hiện tại không phải 'dev' ('$branchCheck'). Đã dừng trước khi đẩy."
            exit 1
        }

        Write-Info 'Phát hiện thay đổi mới chỉ có trên laptop (GitHub chưa đổi):'
        if ($changes.Count -gt 0) {
            Write-Host ''
            Write-Info 'File sửa chưa commit:'
            git -c core.quotepath=false status -s
        }
        if ($ahead -gt 0) {
            Write-Host ''
            Write-Info "Commit chờ đẩy ($ahead):"
            git log --oneline origin/dev..HEAD
        }
        Write-Host ''
        Write-Warn '[LƯU Ý BẢO MẬT] Repo đang Public - KHÔNG đẩy mật khẩu, API key, token hay thông tin nhạy cảm!'

        if (-not $NonInteractive) {
            $confirmInput = Read-Host "Xác nhận đẩy các thay đổi trên lên nhánh 'dev' (GitHub Public)? Nhập Y để đẩy, hoặc bấm N / Enter để hủy"
            if ($null -eq $confirmInput -or $confirmInput.Trim() -notmatch '^(?i)y(es)?$') {
                Write-Warn 'Đã hủy đẩy lên GitHub. Không có gì thay đổi.'
                exit 0
            }
        } elseif (-not $ConfirmPush) {
            Write-Warn 'Đã hủy đẩy lên GitHub (chế độ không tương tác thiếu cờ -ConfirmPush). Không có gì thay đổi.'
            exit 1
        }

        if ($changes.Count -gt 0) {
            $commitMsg = $Message.Trim()
            if (-not $commitMsg -and -not $NonInteractive) {
                $userInput = Read-Host 'Nhập ghi chú bàn giao ngắn (bấm Enter để dùng mặc định)'
                if ($null -ne $userInput) {
                    $commitMsg = $userInput.Trim()
                }
            }
            if (-not $commitMsg) {
                $timestamp = Get-Date -Format 'yyyy-MM-dd HH:mm'
                $commitMsg = "WIP handoff $timestamp (laptop)"
            }

            Write-Info 'Đang gom file thay đổi (git add -A)...'
            git add -A
            if ($LASTEXITCODE -ne 0) {
                Write-Err '[LỖI] git add thất bại.'
                exit 1
            }

            $stagedFiles = @(git -c core.quotepath=false diff --cached --name-only | Where-Object { $_ -and $_.Trim() -ne '' })
            $blocked = @()
            foreach ($file in $stagedFiles) {
                if (Test-ForbiddenFile $file) {
                    $blocked += $file
                }
            }
            if ($blocked.Count -gt 0) {
                git reset | Out-Null
                Write-Err '[CHẶN BẢO MẬT] Phát hiện file nhạy cảm không được phép đẩy lên GitHub:'
                foreach ($b in $blocked) {
                    Write-Err "  - $b"
                }
                Write-Warn 'Đã hủy gom file (git reset). Hãy kiểm tra .gitignore hoặc xóa file nhạy cảm trước khi đẩy.'
                exit 1
            }

            Write-Info "Đang tạo commit: $commitMsg"
            $commitExit = Invoke-GitCommitUtf8 $commitMsg
            if ($commitExit -ne 0) {
                Write-Err '[LỖI] git commit thất bại. Kiểm tra cấu hình git user.name và user.email.'
                exit 1
            }
        }

        Write-Info 'Đang đẩy lên GitHub (git push -u origin dev)...'
        git push -u origin dev
        if ($LASTEXITCODE -ne 0) {
            Write-Err '[LỖI] Đẩy code lên GitHub thất bại.'
            Write-Warn 'Kiểm tra kết nối mạng hoặc đăng nhập GitHub tài khoản antinpharma.'
            exit 1
        }

        Write-Host ''
        Write-Ok "[THÀNH CÔNG] Đã đẩy nhánh 'dev' lên GitHub!"
        Write-Host 'Commit mới nhất:'
        git log -n 1 --oneline
        Write-Host ''
        Write-Info 'Tiếp theo: sang Antigravity Web và nhắn -> "Nhận ca trên nhánh dev"'
        exit 0
    }
} finally {
    Pop-Location
}
