(Get-ChildItem b -Recurse -File | Select-String -Pattern needle -List | Measure-Object).Count
