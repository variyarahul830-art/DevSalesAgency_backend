$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
$token = (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login='9000000000';password='Admin@12345'} | ConvertTo-Json)).token

$synthetic = Join-Path $env:TEMP "sample_invoice.png"
& "C:\MyProj\test\ocr-service\.venv\Scripts\python.exe" "C:\MyProj\test\ocr-service\tests\make_sample_invoice.py" $synthetic | Out-Null

foreach ($file in @("C:\MyProj\test\ocr-service\tests\samples\apfel_invoice_scan.pdf", $synthetic)) {
  "`n=== $(Split-Path $file -Leaf) ==="
  $up = curl.exe -s -H "Authorization: Bearer $token" -F "file=@$file" "$base/purchases/upload" | ConvertFrom-Json
  if (-not $up.bill) { "Upload failed: " + ($up | ConvertTo-Json -Compress); continue }
  $b = $up.bill
  "bill id=$($b.id) number=$($b.billNumber) date=$($b.billDate) items=$($b.items.Count) source=$($b.source) llmError=$($b.llmError)"
  $b.items | ForEach-Object { "  - qty=$($_.quantity)  |  $($_.rawText)  |  product=$($_.productId) ($($_.matchSource))" }
  "  rate/amount fields returned: " + (($b.items[0].PSObject.Properties.Name | Where-Object { $_ -in 'rate','amount','gstPercent' }) -join ",")
}
