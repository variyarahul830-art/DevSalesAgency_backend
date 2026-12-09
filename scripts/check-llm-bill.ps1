$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
$token = (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login='9000000000';password='Admin@12345'} | ConvertTo-Json)).token
for ($i = 0; $i -lt 40; $i++) { try { Invoke-WebRequest http://127.0.0.1:7860/ -UseBasicParsing -TimeoutSec 3 | Out-Null; break } catch { Start-Sleep 3 } }

$file = "C:\MyProj\test\ocr-service\tests\samples\apfel_invoice_scan.pdf"
$sw = [Diagnostics.Stopwatch]::StartNew()
$up = curl.exe -s -m 600 -H "Authorization: Bearer $token" -F "file=@$file" "$base/purchases/upload" | ConvertFrom-Json
$b = $up.bill
"took $([int]$sw.Elapsed.TotalSeconds)s  source=$($b.source)  llmError=$($b.llmError)  items=$($b.items.Count)"
$b.items | ForEach-Object { "  qty=$($_.quantity)  |  $($_.rawText)  |  product=$($_.productId) ($($_.matchSource))" }
