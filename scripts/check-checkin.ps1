$ErrorActionPreference = "Stop"
$base = "http://localhost:4000/api"
function Login($l, $p) { (Invoke-RestMethod -Method Post -Uri "$base/auth/login" -ContentType 'application/json' -Body (@{login=$l;password=$p} | ConvertTo-Json)).token }
function Call($t, $method, $path, $body) {
  try { $a = @{ Method=$method; Uri="$base$path"; Headers=@{Authorization="Bearer $t"}; ContentType='application/json' }; if ($body) { $a.Body = ($body | ConvertTo-Json -Depth 5) }; Invoke-RestMethod @a | ConvertTo-Json -Compress -Depth 6 }
  catch { "HTTP " + $_.Exception.Response.StatusCode.value__ + " " + (New-Object IO.StreamReader($_.Exception.Response.GetResponseStream())).ReadToEnd() }
}
$admin = Login '9000000000' 'Admin@12345'
$sales = Login '9000000001' 'Sales@12345'

# Ravi's customer with a saved shop location
$c = ((Invoke-RestMethod -Method Post -Uri "$base/graphql" -Headers @{Authorization="Bearer $sales"} -ContentType 'application/json' -Body (@{query='{ customers(where:{latitude:{_is_null:false}}, limit:1) { id business_name latitude longitude } }'} | ConvertTo-Json)).data.customers)[0]
"customer: $($c.business_name) at $($c.latitude), $($c.longitude)"
$now = (Get-Date).ToUniversalTime().ToString("o")
$old = (Get-Date).ToUniversalTime().AddMinutes(-30).ToString("o")

"1) no location (expect 400):        " + (Call $sales Post "/visits/check-in" @{customerId=[int]$c.id})
"2) old GPS fix (expect 400):        " + (Call $sales Post "/visits/check-in" @{customerId=[int]$c.id; lat=$c.latitude; lng=$c.longitude; fixedAt=$old})
"3) at the shop (expect ~0-20 m):    " + (Call $sales Post "/visits/check-in" @{customerId=[int]$c.id; lat=([double]$c.latitude + 0.00005); lng=$c.longitude; fixedAt=$now})
"4) 3 km away (expect ~3000 m):      " + (Call $sales Post "/visits/check-in" @{customerId=[int]$c.id; lat=([double]$c.latitude + 0.027); lng=$c.longitude; fixedAt=$now})
"5) admin can read both locations:   " + ((Invoke-RestMethod -Method Post -Uri "$base/graphql" -Headers @{Authorization="Bearer $admin"} -ContentType 'application/json' -Body (@{query='{ visits(order_by:{id:desc}, limit:2) { latitude longitude distance_from_customer_m checked_in_at customer { business_name latitude longitude } } }'} | ConvertTo-Json)).data.visits | ForEach-Object { "$($_.distance_from_customer_m)m" }) -join ", "
