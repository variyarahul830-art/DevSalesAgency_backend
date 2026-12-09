$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
$token = (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login='9000000000';password='Admin@12345'} | ConvertTo-Json)).token
$sales = (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login='9000000001';password='Sales@12345'} | ConvertTo-Json)).token

function Call($t, $method, $path, $body) {
  try { $a = @{ Method=$method; Uri="$base$path"; Headers=@{Authorization="Bearer $t"}; ContentType='application/json' }; if ($body) { $a.Body = ($body | ConvertTo-Json -Depth 5) }; Invoke-RestMethod @a | ConvertTo-Json -Compress -Depth 6 }
  catch { "HTTP " + $_.Exception.Response.StatusCode.value__ + " " + (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() }
}
function Gql($q) { (Invoke-RestMethod -Method Post -Uri "$base/graphql" -Headers @{Authorization="Bearer $token"} -ContentType 'application/json' -Body (@{query=$q} | ConvertTo-Json)).data }

# Set up: two approved orders (oldest first) for one customer, so we can see the split.
$d = Gql '{ products(where:{sku:{_eq:"UREA-45KG"}}) { id } customers(where:{customer_code:{_eq:"C001"}}) { id } }'
$cust = [int]$d.customers[0].id; $prod = [int]$d.products[0].id
"setup: creating and approving two orders for customer $cust ..."
$ids = @()
foreach ($i in 1..2) {
  $o = Call $sales Post "/orders" @{customerId=$cust; items=@(@{productId=$prod; quantity=10 * $i})} | ConvertFrom-Json
  Call $token Post "/orders/$($o.order.id)/approve" $null | Out-Null
  $ids += $o.order.id
  "  order $($o.order.orderNumber) total $($o.order.grandTotal)"
}
$due = (Gql "{ customer_balances(where:{customer_id:{_eq:$cust}}) { total_outstanding } }").customer_balances[0].total_outstanding
"customer outstanding before: $due"

"1) salesperson tries (expect 403): " + (Call $sales Post "/payments/customer" @{customerId=$cust; amount=10; method="cash"})
"2) overpay (expect 409):           " + (Call $token Post "/payments/customer" @{customerId=$cust; amount=($due + 100); method="cash"})
"3) future date (expect 400):       " + (Call $token Post "/payments/customer" @{customerId=$cust; amount=10; method="cash"; paymentDate="2099-01-01"})
$part = [math]::Round($due / 2, 2)
"4) pay $part oldest-first (spans orders): " + (Call $token Post "/payments/customer" @{customerId=$cust; amount=$part; method="upi"; reference="TEST-UPI-1"; paymentDate="2026-10-20"})
"5) pay specific order $($ids[1]) 50:  " + (Call $token Post "/payments/customer" @{customerId=$cust; orderId=$ids[1]; amount=50; method="cash"})
$left = (Gql "{ customer_balances(where:{customer_id:{_eq:$cust}}) { total_outstanding } }").customer_balances[0].total_outstanding
"6) pay the rest ($left):          " + (Call $token Post "/payments/customer" @{customerId=$cust; amount=$left; method="bank_transfer"})
"7) customer outstanding after:     " + (Gql "{ customer_balances(where:{customer_id:{_eq:$cust}}) { total_outstanding } }").customer_balances[0].total_outstanding
"8) order payment statuses:         " + ((Gql "{ orders(where:{id:{_in:[$($ids -join ',')]}}, order_by:{id:asc}) { order_number payment_status } }").orders | ForEach-Object { "$($_.order_number)=$($_.payment_status)" }) -join ", "
