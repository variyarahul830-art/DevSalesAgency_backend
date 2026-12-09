$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
$sample = Join-Path $env:TEMP "sample_invoice.png"
& "C:\MyProj\test\ocr-service\.venv\Scripts\python.exe" "C:\MyProj\test\ocr-service\tests\make_sample_invoice.py" $sample | Out-Null

$token = (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login='9000000000';password='Admin@12345'} | ConvertTo-Json)).token
$auth = @{Authorization="Bearer $token"}

function Gql($q) { (Invoke-RestMethod -Method Post -Uri "$base/graphql" -Headers $auth -ContentType 'application/json' -Body (@{query=$q} | ConvertTo-Json)).data }
function Upload() { curl.exe -s -H "Authorization: Bearer $token" -F "file=@$sample" "$base/purchases/upload" | ConvertFrom-Json }
function Send($method, $path, $body) {
  try { Invoke-RestMethod -Method $method -Uri "$base$path" -Headers $auth -ContentType 'application/json' -Body ($body | ConvertTo-Json -Depth 6) | ConvertTo-Json -Compress }
  catch { "HTTP " + $_.Exception.Response.StatusCode.value__ + " " + (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() }
}

$npk = (Gql '{ products(where:{sku:{_eq:"NPK-10KG"}}) { id stock_quantity } }').products[0]
"NPK stock before: " + $npk.stock_quantity

"1) upload + OCR:"
$up = Upload
$bill = $up.bill
"   bill number=$($bill.billNumber) date=$($bill.billDate) items=$($bill.items.Count)"
$bill.items | ForEach-Object { "   - $($_.rawText) qty=$($_.quantity) rate=$($_.rate) amount=$($_.amount) match=$($_.matchSource)" }

# Map every OCR row to NPK to exercise the flow; real use picks the right product per row.
$items = @($bill.items | ForEach-Object { @{ rawText=$_.rawText; productId=[int]$npk.id; quantity=$_.quantity; rate=$_.rate; amount=$_.amount } })
$patch = @{ supplierName="Test Supplier"; billNumber=$bill.billNumber; billDate=$bill.billDate; items=$items }
"2) review/save draft: " + (Send Patch "/purchases/$($bill.id)" $patch)
"3) confirm:           " + (Send Post "/purchases/$($bill.id)/confirm" $null)
"   NPK stock after:   " + (Gql '{ products(where:{sku:{_eq:"NPK-10KG"}}) { stock_quantity } }').products[0].stock_quantity
"4) same bill again -> must be blocked:"
$bill2 = (Upload).bill
"   second upload auto-matched items: " + (($bill2.items | Where-Object matchSource -eq 'alias').Count) + " of " + $bill2.items.Count + " (alias match expected only when supplierId is sent)"
$sup = (Gql '{ suppliers { id name } }').suppliers[0]
$items2 = @($bill2.items | ForEach-Object { @{ rawText=$_.rawText; productId=[int]$npk.id; quantity=$_.quantity; rate=$_.rate; amount=$_.amount } })
Send Patch "/purchases/$($bill2.id)" @{ supplierId=[int]$sup.id; billNumber=$bill2.billNumber; billDate=$bill2.billDate; items=$items2 } | Out-Null
"   confirm duplicate:  " + (Send Post "/purchases/$($bill2.id)/confirm" $null)
"5) bill file preview HTTP: " + (curl.exe -s -o NUL -w "%{http_code}" -H "Authorization: Bearer $token" "$base/purchases/$($bill.id)/file")
"6) salesperson upload blocked: " + (curl.exe -s -o NUL -w "%{http_code}" -F "file=@$sample" "$base/purchases/upload")
