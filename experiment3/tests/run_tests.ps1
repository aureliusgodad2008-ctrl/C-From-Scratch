$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
Push-Location $root

$tempDir = Join-Path $env:TEMP ("aqi_test_" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $tempDir | Out-Null

$serverProc = $null
try {
    Write-Host "[1/4] Compiling C engine with -Wall -Wextra and Java server..."
    gcc -O2 -Wall -Wextra test.c -o aqi_system.exe
    if ($LASTEXITCODE -ne 0) { throw "gcc compilation failed" }

    javac Server.java
    if ($LASTEXITCODE -ne 0) { throw "javac compilation failed" }

    Write-Host "[2/4] Running C unit self-tests..."
    $cTestOut = .\aqi_system.exe --test
    Write-Host $cTestOut
    if ($LASTEXITCODE -ne 0) { throw "C self-tests failed" }

    Write-Host "[3/4] Testing DATA_DIR isolation, strict validation, and sync-batch in C..."
    $env:DATA_DIR = $tempDir
    $env:OFFICIAL_PASSWORD = "TEST PASS 2026"

    $report = .\aqi_system.exe --json report | ConvertFrom-Json
    if ($report.stations.Count -ne 48) { throw "Expected 48 seeded stations, got $($report.stations.Count)" }
    if ($report.cities.Count -ne 6 -or $report.citySummaries.Count -ne 6) { throw "Expected 6 cities and 6 citySummaries" }
    if (-not (Test-Path (Join-Path $tempDir "STATIONS.DAT"))) { throw "DATA_DIR seeding failed" }

    $delhiOnly = .\aqi_system.exe --json report Delhi | ConvertFrom-Json
    if ($delhiOnly.stations.Count -ne 8 -or $delhiOnly.cities.Count -ne 6) { throw "Expected 8 Delhi stations and 6 total cities" }

    $badId = .\aqi_system.exe --json detail abc | ConvertFrom-Json
    if ($badId.found -ne $false) { throw "Invalid detail ID was not rejected" }

    $batch = .\aqi_system.exe --json sync-batch "TEST PASS 2026" "28-11-2026" 24 101 50 30 20 35 0.6 10 15 0.2 102 60 35 22 38 0.7 12 18 0.2 | ConvertFrom-Json
    if (-not $batch.ok -or $batch.updated -ne 2) { throw "Batch sync failed in C" }

    $ext600 = .\aqi_system.exe --json edit-aqi "TEST PASS 2026" 102 "28-11-2026" 24 590 510 50 50 1.0 40 200 0.5 | ConvertFrom-Json
    if (-not $ext600.ok -or $ext600.aqi -ne 600) { throw "Expected AQI 600 calculation at severe ceiling, got $($ext600.aqi)" }

    $stdinRecovery = "abc`n3`n" | .\aqi_system.exe
    if (($stdinRecovery -join "`n") -notmatch "Invalid integer") { throw "Safe scanf terminal recovery failed" }

    Write-Host "[4/4] Testing Server.java HTTP endpoints, security headers, CRUD, and auth sessions..."
    $serverProc = Start-Process java -ArgumentList "Server" -PassThru -NoNewWindow
    Start-Sleep -Seconds 2

    $healthHeaders = curl.exe --noproxy '*' -s -D - -o nul http://127.0.0.1:8080/health
    if (($healthHeaders -join "`n") -notmatch "200") { throw "Expected /health 200" }
    if (($healthHeaders -join "`n") -notmatch "X-Content-Type-Options:\s*nosniff") { throw "Missing nosniff header" }
    if (($healthHeaders -join "`n") -notmatch "X-Frame-Options:\s*SAMEORIGIN") { throw "Missing X-Frame-Options header" }
    if (($healthHeaders -join "`n") -notmatch "Referrer-Policy:\s*no-referrer") { throw "Missing Referrer-Policy header" }
    if (($healthHeaders -join "`n") -notmatch "Cache-Control:\s*no-store") { throw "Missing Cache-Control: no-store header" }
    if (($healthHeaders -join "`n") -notmatch "Content-Security-Policy:") { throw "Missing Content-Security-Policy header" }

    $bigBodyFile = Join-Path $tempDir "oversized.txt"
    [System.IO.File]::WriteAllText($bigBodyFile, "id=" + ("x" * 70000))
    $tooLargeCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" -X POST --data-binary "@$bigBodyFile" http://127.0.0.1:8080/api/report
    if ($tooLargeCode -ne "413") { throw "Expected 413 for oversized POST body, got $tooLargeCode" }

    $rootHeaders = curl.exe --noproxy '*' -s -D - -o nul http://127.0.0.1:8080/
    if (($rootHeaders -join "`n") -notmatch "Content-Security-Policy:") { throw "Missing CSP on /" }
    $rootCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" http://127.0.0.1:8080/
    if ($rootCode -ne "200") { throw "Expected / 200, got $rootCode" }

    $archCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" http://127.0.0.1:8080/architecture.html
    if ($archCode -ne "200") { throw "Expected /architecture.html 200, got $archCode" }

    $indPageCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" http://127.0.0.1:8080/industry.html
    if ($indPageCode -ne "200") { throw "Expected /industry.html 200, got $indPageCode" }

    $cssHeaders = (curl.exe --noproxy '*' -s -D - -o nul "http://127.0.0.1:8080/style.css?v=20261230r3") -join "`n"
    if ($cssHeaders -notmatch "Cache-Control:\s*public,\s*max-age=86400") { throw "Missing max-age=86400 header on CSS" }
    if ($cssHeaders -notmatch "Expires:") { throw "Missing Expires header on CSS" }
    if ($cssHeaders -notmatch "Vary:\s*Accept-Encoding") { throw "Missing Vary: Accept-Encoding header on CSS" }
    if ($cssHeaders -notmatch 'ETag:\s*"([^"]+)"') { throw "Missing ETag header on CSS" }
    $etagRaw = $Matches[1]
    $ifNoneHdr = 'If-None-Match: \"' + $etagRaw + '\"'
    $notModCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" -H $ifNoneHdr "http://127.0.0.1:8080/style.css?v=20261230r3"
    if ($notModCode -ne "304") { throw "Expected 304 Not Modified for matching ETag, got $notModCode" }

    $gzipStaticHeaders = (curl.exe --noproxy '*' -s -D - -o nul -H "Accept-Encoding: gzip" "http://127.0.0.1:8080/script.js?v=20261230r3") -join "`n"
    if ($gzipStaticHeaders -notmatch "Content-Encoding:\s*gzip") { throw "Expected Content-Encoding: gzip on script.js" }

    $gzipApiHeaders = (curl.exe --noproxy '*' -s -D - -o nul -H "Accept-Encoding: gzip" -X POST http://127.0.0.1:8080/api/report) -join "`n"
    if ($gzipApiHeaders -notmatch "Content-Encoding:\s*gzip") { throw "Expected Content-Encoding: gzip on /api/report" }
    $gzipReport = curl.exe --noproxy '*' --compressed -s -X POST http://127.0.0.1:8080/api/report | ConvertFrom-Json
    if ($gzipReport.stations.Count -ne 48) { throw "Gzipped /api/report JSON parse failed" }

    $srcCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" http://127.0.0.1:8080/test.c
    if ($srcCode -ne "404") { throw "Expected /test.c 404, got $srcCode" }

    $getLoginCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" http://127.0.0.1:8080/api/login
    if ($getLoginCode -ne "405") { throw "Expected GET /api/login 405, got $getLoginCode" }

    $unauthIndCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" -X POST http://127.0.0.1:8080/api/industries
    if ($unauthIndCode -ne "401") { throw "Expected unauth /api/industries 401, got $unauthIndCode" }

    $cookieFile = Join-Path $tempDir "cookies.txt"
    $sessBefore = curl.exe --noproxy '*' -s http://127.0.0.1:8080/api/session | ConvertFrom-Json
    if ($sessBefore.authenticated -ne $false) { throw "Expected unauthenticated /api/session=false" }

    $badLoginCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" -X POST -d "pass=WRONG" http://127.0.0.1:8080/api/login
    if ($badLoginCode -ne "401") { throw "Expected wrong login 401, got $badLoginCode" }

    $loginResp = curl.exe --noproxy '*' -s -c $cookieFile -X POST --data-urlencode "pass=TEST PASS 2026" http://127.0.0.1:8080/api/login | ConvertFrom-Json
    if (-not $loginResp.ok -or [string]::IsNullOrEmpty($loginResp.token)) { throw "Valid login failed" }

    $sessCookieCheck = curl.exe --noproxy '*' -s -b $cookieFile http://127.0.0.1:8080/api/session | ConvertFrom-Json
    if ($sessCookieCheck.authenticated -ne $true) { throw "Expected /api/session=true via HttpOnly cookie" }

    $indResp = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" http://127.0.0.1:8080/api/industries | ConvertFrom-Json
    if (-not $indResp.ok -or $indResp.industries.Count -ne 8) { throw "Expected 8 seeded industries, got $($indResp.industries.Count)" }

    $delhiHttp = curl.exe --noproxy '*' -s -X POST -d "city=Delhi" http://127.0.0.1:8080/api/report | ConvertFrom-Json
    if ($delhiHttp.stations.Count -ne 8 -or $delhiHttp.citySummaries.Count -ne 6) { throw "HTTP city=Delhi filter failed" }

    $badBatch = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" -d "date=28-11-2026&hours=24&count=1.5" http://127.0.0.1:8080/api/sync-batch | ConvertFrom-Json
    if ($badBatch.ok -ne $false) { throw "Decimal sync-batch count was not rejected safely" }

    $syncResp = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" -d "date=28-11-2026&hours=24&count=1&id_0=101&p_0_0=52&p_0_1=31&p_0_2=21&p_0_3=36&p_0_4=0.6&p_0_5=11&p_0_6=16&p_0_7=0.2" http://127.0.0.1:8080/api/sync-batch | ConvertFrom-Json
    if (-not $syncResp.ok -or $syncResp.updated -ne 1) { throw "HTTP sync-batch failed" }

    $editInd = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" -d "id=201&name=Mahul+Refinery+Updated&zone=Chembur&l0=95&l1=55&l2=75&l3=75&l4=1.8&rate=750" http://127.0.0.1:8080/api/edit-industry | ConvertFrom-Json
    if (-not $editInd.ok) { throw "HTTP edit-industry failed" }

    $indAfterEdit = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" http://127.0.0.1:8080/api/industries | ConvertFrom-Json
    $u201 = $indAfterEdit.industries | Where-Object { $_.id -eq 201 }
    if ($u201.name -ne "Mahul Refinery Updated" -or $u201.penaltyRate -ne 750) { throw "Updated industry data did not persist" }

    $delInd = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" -d "id=201" http://127.0.0.1:8080/api/delete-industry | ConvertFrom-Json
    if (-not $delInd.ok -or $delInd.removedAudits -lt 1) { throw "HTTP delete-industry cascade failed" }

    $delSt = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" -d "id=110" http://127.0.0.1:8080/api/delete-station | ConvertFrom-Json
    if (-not $delSt.ok -or $delSt.removedHistory -lt 1) { throw "HTTP delete-station cascade failed" }

    $reportAfterDel = curl.exe --noproxy '*' -s http://127.0.0.1:8080/api/report | ConvertFrom-Json
    if ($reportAfterDel.stations.Count -ne 47) { throw "Expected 47 stations after delete, got $($reportAfterDel.stations.Count)" }

    $null = curl.exe --noproxy '*' -s -X POST -H "X-Session-Token: $($loginResp.token)" http://127.0.0.1:8080/api/logout
    $afterLogoutCode = curl.exe --noproxy '*' -s -o nul -w "%{http_code}" -X POST -H "X-Session-Token: $($loginResp.token)" http://127.0.0.1:8080/api/industries
    if ($afterLogoutCode -ne "401") { throw "Expected 401 after logout, got $afterLogoutCode" }

    Write-Host "ALL AUTOMATED TESTS PASSED!"
} finally {
    if ($serverProc -ne $null) { Stop-Process -Id $serverProc.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item Env:DATA_DIR -ErrorAction SilentlyContinue
    Remove-Item Env:OFFICIAL_PASSWORD -ErrorAction SilentlyContinue
    if (Test-Path $tempDir) { Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue }
    Pop-Location
}
