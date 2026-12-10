(Get-ChildItem b -Recurse -File | ForEach-Object { Get-Content $_.FullName -Raw } | Measure-Object -Property Length -Sum).Sum
