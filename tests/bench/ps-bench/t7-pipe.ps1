(1..200000 | ForEach-Object { "$_" -replace '7','x' } | Sort-Object -Unique | Measure-Object).Count
