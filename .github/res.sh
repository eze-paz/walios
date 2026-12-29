node -e 'const t=require("fs").readFileSync("summary.txt","utf8");for(let i=0;i<Math.min(t.length,24000);i+=3500)console.log("::notice::"+t.slice(i,i+3500).replace(/%/g,"%25").replace(/\n/g,"%0A"))'
