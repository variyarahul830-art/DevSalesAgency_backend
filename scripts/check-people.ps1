$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
for ($i = 0; $i -lt 30; $i++) { try { Invoke-WebRequest "$base/auth/me" -UseBasicParsing -TimeoutSec 3 | Out-Null } catch { if ($_.Exception.Response) { break } ; Start-Sleep 2 } }

function Login($l, $p) { (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login=$l;password=$p} | ConvertTo-Json)).token }
function Call($method, $path, $token, $body) {
  try {
    $a = @{ Method=$method; Uri="$base$path"; Headers=@{Authorization="Bearer $token"}; ContentType='application/json' }
    if ($body) { $a.Body = ($body | ConvertTo-Json -Depth 5) }
    Invoke-RestMethod @a | ConvertTo-Json -Compress -Depth 6
  } catch {
    $r = $_.Exception.Response; $msg = ""
    if ($r) { $msg = (New-Object IO.StreamReader($r.GetResponseStream())).ReadToEnd() }
    "HTTP " + $r.StatusCode.value__ + " " + $msg
  }
}
function Gql($t, $q) { (Call Post "/graphql" $t @{query=$q}) | ConvertFrom-Json }

$admin = Login '9000000000' 'Admin@12345'
$ravi = Login '9000000001' 'Sales@12345'
$suresh = Login '9000000002' 'Sales@12345'

$ids = (Gql $admin '{ users(where:{role:{_eq:"salesperson"}}, order_by:{id:asc}) { id name } customers(order_by:{id:asc}) { id customer_code assigned_salesperson_id } products(limit:1) { id } }').data
$raviId = [int]$ids.users[0].id; $sureshId = [int]$ids.users[1].id
$c1 = [int]($ids.customers | Where-Object customer_code -eq 'C001').id   # Ravi's
$c2 = [int]($ids.customers | Where-Object customer_code -eq 'C002').id   # Suresh's
$product = [int]$ids.products[0].id

"1) admin creates salesperson:           " + (Call Post "/salespeople" $admin @{name="Temp Rep"; phone="95$(Get-Random -Minimum 10000000 -Maximum 99999999)"; password="TempPass123"})
$mine = (Gql $ravi '{ customers { customer_code } }').data.customers.customer_code -join ","
"2) Ravi sees only his customers:        $mine  (expect C001 only)"
"3) Ravi sees admin-only data:           " + ((Gql $ravi '{ customer_balances { customer_id } }').errors[0].message)
$new = Call Post "/customers" $ravi @{businessName="Ravi New Shop"; phone="9811111111"; addressLine1="1 Test Lane"; city="Guntur"}
"4) Ravi adds customer (auto-assigned):  $new"
$newId = ($new | ConvertFrom-Json).id
"   assigned to: " + ((Gql $admin "{ customers_by_pk(id:$newId) { assigned_salesperson { name } } }").data.customers_by_pk.assigned_salesperson.name)
"5) Ravi edits own customer:             " + (Call Patch "/customers/$c1" $ravi @{city="Guntur"})
"6) Ravi edits Suresh's customer:        " + (Call Patch "/customers/$c2" $ravi @{city="Hacked"})
"7) Ravi cannot reassign himself more:   " + (Call Patch "/customers/$c1" $ravi @{salespersonId=$sureshId})
"   (still Ravi's: " + ((Gql $admin "{ customers_by_pk(id:$c1) { assigned_salesperson { name } } }").data.customers_by_pk.assigned_salesperson.name) + ")"
"8) Ravi orders for Suresh's customer:   " + (Call Post "/orders" $ravi @{customerId=$c2; items=@(@{productId=$product; quantity=1})})
"9) Ravi orders for own customer:        " + (Call Post "/orders" $ravi @{customerId=$c1; items=@(@{productId=$product; quantity=1})})
"10) Ravi check-in at Suresh's customer: " + (Call Post "/visits/check-in" $ravi @{customerId=$c2; lat=16.3; lng=80.4})
"11) admin reassigns C001 to Suresh:     " + (Call Patch "/customers/$c1" $admin @{salespersonId=$sureshId})
"    Ravi sees: " + ((Gql $ravi '{ customers { customer_code } }').data.customers.customer_code -join ",") + " | Suresh sees: " + ((Gql $suresh '{ customers { customer_code } }').data.customers.customer_code -join ",")
Call Patch "/customers/$c1" $admin @{salespersonId=$raviId} | Out-Null
"12) admin reassigned back to Ravi."

Call Post "/tracking/start" $ravi $null | Out-Null
Call Post "/locations" $ravi @(@{lat=16.3067; lng=80.4365; accuracyM=10; battery=80}, @{lat=16.3090; lng=80.4400; accuracyM=12}) | Out-Null
$loc = (Gql $admin "{ users(where:{id:{_eq:$raviId}}) { name last_location { is_online battery_percent } assigned_customers_aggregate { aggregate { count } } } }").data.users[0]
"13) admin sees live location:           online=$($loc.last_location.is_online) battery=$($loc.last_location.battery_percent) customers=$($loc.assigned_customers_aggregate.aggregate.count)"
$hist = (Gql $admin "{ salesperson_locations(where:{salesperson_id:{_eq:$raviId}}, order_by:{recorded_at:asc}) { latitude longitude } }").data.salesperson_locations
"14) admin location history points:      " + $hist.Count
Call Post "/tracking/stop" $ravi $null | Out-Null
