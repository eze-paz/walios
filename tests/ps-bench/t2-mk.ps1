if (Test-Path b) { Remove-Item b -Recurse -Force }
foreach ($d in 0..9) { New-Item -ItemType Directory -Force "b/d$d" | Out-Null; foreach ($i in 0..29) { Set-Content -Path "b/d$d/f$i.txt" -Value ("line one $i`nsome needle text $d`n" + ('0' * 900)) } }
(Get-ChildItem b).Count
