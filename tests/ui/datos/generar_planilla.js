const XLSX = require("xlsx");
const H = ["ESPECÍFICO","","EJERCICIOS","","","SERIE 1","@RPE","SERIE 2","@RPE","SERIE 3","@RPE","SERIE 4","@RPE","OBSERVACIONES"];
const dia = (n, nombre, rpe, filas) => [
  ["CALENTAMIENTO","",`DÍA ${n} · ${nombre}`,"","","","","","","","","","","OBJETIVO DEL DÍA"],
  ["","","Bicicleta 5 min + movilidad dinámica","","","","","","","","","","","Objetivo del día "+n],
  [],[],[], H, ...filas.map(f => ["","",f[0],f[1],rpe, ...f[2], ...Array(8-f[2].length).fill(""), f[3]||""]),
  ["CORE-CARDIO POST ENTRENO","","Dead bug 2×8 por lado","","","","BICICLETA SUAVE 10 MIN"],
  ["VUELTA A LA CALMA","","Caminata suave y movilidad 5 min."], []];
const semana = (t, rpe, kg) => [[t],[],
  ...dia(1,"RODILLA Y GLÚTEO",rpe,[["3×10","Sentadilla con barra a cajón",kg?["20","10","20","10","23","10"]:[],"Técnica"],["3×10–12","Hip thrust",kg?["40","9","42","10"]:[],"Prioridad"],["2×10 por pierna","Zancada inversa asistida",kg?["sin peso","9","sin peso","9"]:[]],["2×12","Ejercicio inventado raro*",kg?["12,5","8"]:[]]]),
  ...dia(2,"TORSO",rpe,[["3×10","Press de pecho en máquina",kg?["20","8"]:[]],["2×20–30 s","Plancha frontal",[]]])];
const rows = [...semana("HIPERTROFIA  semana 1 (09/11)","@6-7",true), ...semana("HIPERTROFIA  semana 2 (16/11)","@7",false)];
const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([["MACROCICLO"],["mes","bloque"]]), "MACROCICLO");
XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), "HIPERTROFIA 2");
XLSX.writeFile(wb, process.argv[2]);
