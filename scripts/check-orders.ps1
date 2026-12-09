$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
function Login($l, $p) { (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login=$l;password=$p} | ConvertTo-Json)).token }
function Call($method, $path, $token, $body) {
  try {
    $args = @{ Method=$method; Uri="$base$path"; Headers=@{Authorization="Bearer $token"}; ContentType='application/json' }
    if ($body) { $args.Body = ($body | ConvertTo-Json -Depth 5) }
    Invoke-RestMethod @args | ConvertTo-Json -Compress -Depth 6
  } catch {
    $r = $_.Exception.Response; $msg = ""
    if ($r) { $msg = (New-Object IO.StreamReader($r.GetResponseStream())).ReadToEnd() }
    "HTTP " + $r.StatusCode.value__ + " " + $msg
  }
}
function Gql($t, $q) { Call Post "/graphql" $t @{query=$q} }

$a = Login '9000000000' 'Admin@12345'
$s = Login '9000000001' 'Sales@12345'
$products = (Invoke-RestMethod -Method Post -Uri "$base/graphql" -Headers @{Authorization="Bearer $a"} -ContentType 'application/json' -Body (@{query='{ products(order_by:{id:asc}) { id sku stock_quantity } customers(order_by:{id:asc}) { id } }'} | ConvertTo-Json)).data
$cust = [int]$products.customers[0].id
$npk = $products.products | Where-Object sku -eq 'NPK-10KG'

"1) create order (10 x NPK 650, 5% disc -> taxable 6175 + 2.5% CGST 154.38 + 2.5% SGST 154.38 = 6483.76 expected):"
$o = Call Post "/orders" $s @{customerId=$cust; items=@(@{productId=[int]$npk.id; quantity=10})}
$o
$orderId = ($o | ConvertFrom-Json).order.id
"2) salesperson cannot approve:        " + (Call Post "/orders/$orderId/approve" $s $null)
"3) payment before approval is blocked: " + (Call Post "/payments" $a @{orderId=$orderId; amount=100; method='cash'})
"4) admin approves:                    " + (Call Post "/orders/$orderId/approve" $a $null)
"5) approve again is blocked:          " + (Call Post "/orders/$orderId/approve" $a $null)
"6) part payment 3000:                 " + (Call Post "/payments" $a @{orderId=$orderId; amount=3000; method='upi'; reference='UPI123'})
"7) overpay is blocked:                " + (Call Post "/payments" $a @{orderId=$orderId; amount=999999; method='cash'})
"8) balances (admin):                  " + (Gql $a "{ order_balances(where:{order_id:{_eq:$orderId}}) { grand_total amount_paid amount_remaining computed_payment_status } customer_balances(where:{total_outstanding:{_gt:0}}) { business_name total_outstanding } }")
"9) stock after sale (expect 30):      " + (Gql $a '{ products(where:{sku:{_eq:"NPK-10KG"}}) { stock_quantity } stock_ledger(limit:1, order_by:{id:desc}) { movement_type quantity_change quantity_after } }')
"10) tracking start / locations / stop: " + (Call Post "/tracking/start" $s $null)
Call Post "/locations" $s @(@{lat=16.3067; lng=80.4365; accuracyM=10}, @{lat=16.3070; lng=80.4370; accuracyM=12}) 
"11) visit check-in:                   " + (Call Post "/visits/check-in" $s @{customerId=$cust; lat=16.3068; lng=80.4366})
"12) admin map data:                   " + (Gql $a '{ salesperson_last_location { salesperson_name latitude longitude is_online } }')
Call Post "/tracking/stop" $s $null
