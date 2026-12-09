$ErrorActionPreference = "Stop"
function Login($l, $p) {
  (Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/auth/login -ContentType 'application/json' -Body (@{login=$l;password=$p} | ConvertTo-Json)).token
}
function Gql($t, $q) {
  try {
    Invoke-RestMethod -Method Post -Uri http://localhost:4000/api/graphql -Headers @{Authorization="Bearer $t"} -ContentType 'application/json' -Body (@{query=$q} | ConvertTo-Json) | ConvertTo-Json -Compress -Depth 5
  } catch { "HTTP " + $_.Exception.Response.StatusCode.value__ }
}
$a = Login '9000000000' 'Admin@12345'
$s = Login '9000000001' 'Sales@12345'
"admin products:   " + (Gql $a '{ products { sku stock_quantity } }')
"admin balances:   " + (Gql $a '{ customer_balances { business_name total_outstanding } }')
"sales products:   " + (Gql $s '{ products { sku } }')
"sales balances (denied expected): " + (Gql $s '{ customer_balances { business_name } }')
"sales purchases (denied expected): " + (Gql $s '{ purchase_bills { id } }')
"password_hash (HTTP 403 expected): " + (Gql $a '{ users { password_hash } }')
"bad token (HTTP 401 expected): " + (Gql 'x' '{ products { sku } }')
try { Invoke-RestMethod -Method Post -Uri http://localhost:8080/v1/graphql -ContentType 'application/json' -Body '{"query":"{ products { sku } }"}' | ConvertTo-Json -Compress } catch { "direct hasura without secret: HTTP " + $_.Exception.Response.StatusCode.value__ }
