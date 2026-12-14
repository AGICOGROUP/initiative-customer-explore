import { useRef, useState } from "react";
import countries from "./data/countries.json";

const south = new Set("AR BO BR CL CO EC FK GF GY PE PY SR UY VE".split(" "));
const continents = [
  ["Asia", "亚洲"], ["Africa", "非洲"], ["Europe", "欧洲"],
  ["North", "北美洲"], ["South", "南美洲"], ["Oceania", "大洋洲"], ["Antarctic", "南极洲"],
];
const byContinent = new Map(continents.map(([key]) => [key, []]));
for (const {region, iso2, zh} of countries) {
  const key = region === "Americas" ? (south.has(iso2) ? "South" : "North") : region;
  byContinent.get(key).push({iso2,zh});
}
for (const list of byContinent.values()) list.sort((a,b) => a.zh.localeCompare(b.zh,"zh-CN"));

const industries = [
  "水泥厂", "熟料厂", "粉磨站", "石灰厂", "商品混凝土搅拌站", "砂石骨料厂",
  "钢铁厂", "矿山", "砖瓦厂", "陶瓷厂", "玻璃厂", "纺织厂", "造纸厂", "食品加工厂", "化工厂",
];

export function CreatePicker({field, select, disabled}) {
  const dialog = useRef(null);
  const [continent, setContinent] = useState("Asia");
  const country = field === "country";
  const title = country ? "选择国家 / 地区" : "选择企业领域";
  const heading = field + "-picker-title";
  const choices = country
    ? (byContinent.get(continent) ?? []).map(({iso2, zh})=>({key:iso2, label:zh}))
    : industries.map(label=>({key:label,label}));
  function choose(value) {
    select(value);
    dialog.current.close();
  }
  return <>
    <button className="picker-open" type="button" aria-haspopup="dialog" disabled={disabled}
      onClick={()=>dialog.current.showModal()}>{title}</button>
    <dialog className="create-picker" ref={dialog} aria-labelledby={heading}>
      <header><h1 id={heading}>{title}</h1><button type="button" autoFocus
        onClick={()=>dialog.current.close()}>取消</button></header>
      <div className={country ? "picker-country" : undefined}>
        {country && <div className="picker-continents" role="group" aria-label="大洲">
          {continents.map(([key,label])=><button type="button" key={key} aria-pressed={continent===key}
            onClick={()=>setContinent(key)}>{label}</button>)}
        </div>}
        <div className="picker-options" key={country ? continent : field} role="group"
          aria-label={country ? "国家及地区" : "企业领域预设"}>
          {choices.map(({key,label})=><button type="button" key={key} onClick={()=>choose(label)}>{label}</button>)}
        </div>
      </div>
    </dialog>
  </>;
}
