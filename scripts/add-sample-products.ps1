$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
$token = (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login='9000000000';password='Admin@12345'} | ConvertTo-Json)).token
$auth = @{Authorization="Bearer $token"}

# Products from invoice T13609 (Apfel Global Foods). Selling price starts at the invoice rate; edit it in Products & stock.
$products = @(
  @{ sku="BESAN-1KG";   productName="Apple Brand Besan 1KG Pac. (10KG bag)";   hsnCode="11061000"; sellingPrice=885.25 },
  @{ sku="BESAN-500G";  productName="Apple Brand Besan 500GM Pac. (10KG bag)"; hsnCode="11061000"; sellingPrice=895.25 },
  @{ sku="AATA-5KG";    productName="Apple Brand Aata 5KG Pack (30KG bag)";    hsnCode="11010000"; sellingPrice=1050.25 },
  @{ sku="MAIDA-500G";  productName="Apple Brand Maida 500GM Pac. (10KG bag)"; hsnCode="11010000"; sellingPrice=425.25 },
  @{ sku="SUJI-500G";   productName="Apple Brand Suji 500GM Pac. (10KG bag)";  hsnCode="11010000"; sellingPrice=465.25 },
  @{ sku="DALIA-500G";  productName="Apple Brand Dalia 500GM Pack (10KG bag)"; hsnCode="11031110"; sellingPrice=435.25 }
)
foreach ($p in $products) {
  $p.unit = "bag"; $p.lowStockThreshold = 10
  try { Invoke-RestMethod -Method Post -Uri "$base/products" -Headers $auth -ContentType 'application/json' -Body ($p | ConvertTo-Json) | Out-Null; "added   $($p.sku)" }
  catch { if ($_.Exception.Response.StatusCode.value__ -eq 409) { "exists  $($p.sku)" } else { throw } }
}

$pdf = "C:\MyProj\test\ocr-service\tests\samples\apfel_invoice_scan.pdf"
"`nUploading scanned PDF through OCR (may take a minute)..."
$up = curl.exe -s -H "Authorization: Bearer $token" -F "file=@$pdf" "$base/purchases/upload" | ConvertFrom-Json
if (-not $up.bill) { "Upload failed: " + ($up | ConvertTo-Json -Compress); exit 1 }
$b = $up.bill
"bill number=$($b.billNumber) date=$($b.billDate) items=$($b.items.Count)"
$b.items | ForEach-Object { "  - $($_.rawText) | qty=$($_.quantity) rate=$($_.rate) amount=$($_.amount) | product=$($_.productId) ($($_.matchSource))" }
"draft bill id: $($b.id)"
