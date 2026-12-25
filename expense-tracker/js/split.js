// ── SPLIT ──────────────────────────────────────────────────────────────────
// A split purchase keeps the full price in entry.split.full, and entry.amount becomes your half,
// so every total, chart and goal counts the half without knowing about splits. The other half is
// "to be repaid" until split.paid is true.
let splitPicks=null;      // ids ticked in History after tapping Choose; null when not choosing
let splitPicksFor='';     // the month and category being chosen from
let splitVisible=[];      // purchases the History list shows that can still be split

// an odd cent stays with you, so the two halves always add up to the full price
function splitHalf(full){ return Math.ceil(Math.round(full*100)/2)/100; }
function splitOwed(e){ return e.split&&!e.split.paid&&!e.isIncome?money(e.split.full-e.amount):0; }
function sumOwed(entries){ return entries.reduce((s,e)=>addMoney(s,splitOwed(e)),0); }
function canSplit(e){ return !e.isIncome&&!e.split&&e.amount>=0.02; }
function withoutSplit(e){ const {split,...rest}=e; return split?{...rest,amount:split.full}:e; }

function changeSplits(y,m,change){
  DB.save(y,m,DB.get(y,m).map(change));
  splitPicks=null;
  refresh();
}
function splitEntries(ids){
  const chosen=new Set(ids);
  if(!chosen.size) return;
  changeSplits(yr,mo,e=>chosen.has(e.id)&&canSplit(e)?{...e,amount:splitHalf(e.amount),split:{full:e.amount,paid:false}}:e);
  toast(`Split ${chosen.size} purchase${chosen.size===1?'':'s'} ✓`);
}
function markSplitsPaid(y,m){
  const owed=sumOwed(DB.get(y,m));
  if(!confirm(`Mark ${eur(owed)} for ${MONTHS[m]} ${y} as paid?`)) return;
  changeSplits(y,m,e=>e.split&&!e.split.paid?{...e,split:{...e.split,paid:true}}:e);
  toast('Paid ✓');
}
// undoes the category's splits that aren't paid yet; a paid one can be undone from its Edit page
function undoCategorySplits(categoryId){
  const undoable=e=>e.category===categoryId&&!e.isIncome&&e.split&&!e.split.paid;
  const count=DB.get(yr,mo).filter(undoable).length;
  if(!confirm(`Undo the split for ${count} purchase${count===1?'':'s'}? ${count===1?'It goes':'They go'} back to the full price.`)) return;
  changeSplits(yr,mo,e=>undoable(e)?withoutSplit(e):e);
  toast('Split undone');
}

// Home: the selected month's amount, then any earlier month that still isn't paid
function renderRepayBox(){
  const now=yr*12+mo;
  const months=monthKeysWithEntries().filter(([y,m])=>y*12+m<=now)
    .map(([y,m])=>({y,m,owed:sumOwed(DB.get(y,m))})).filter(x=>x.owed>0)
    .sort((a,b)=>(b.y*12+b.m)-(a.y*12+a.m));
  document.getElementById('repayBox').innerHTML=months.map(({y,m,owed})=>`<div class="repay-row">
    <div><div class="repay-lbl">To be repaid${y===yr&&m===mo?'':` · ${MONTHS[m]}${y===yr?'':` ${y}`}`}</div><div class="repay-val">${eur(owed)}</div></div>
    <button class="form-btn confirm" type="button" onclick="markSplitsPaid(${y},${m})" aria-label="Mark ${MONTHS[m]} ${y} as paid">Paid</button>
  </div>`).join('');
}

// History: the split buttons, shown for one category in one month
function renderSplitBar(shown,categoryId){
  const bar=document.getElementById('splitBar');
  const active=!!categoryId&&historyScope==='month';
  const key=`${yr}-${mo}-${categoryId}`;
  if(!active||key!==splitPicksFor) splitPicks=null;
  splitPicksFor=key;
  splitVisible=active?shown.filter(canSplit):[];
  if(!splitVisible.length) splitPicks=null;
  const undo=active&&!splitPicks&&shown.some(e=>e.split&&!e.split.paid&&!e.isIncome);
  let buttons='';
  if(splitPicks){
    splitPicks=splitPicks.filter(id=>splitVisible.some(e=>e.id===id));
    const total=sumAmounts(splitVisible.filter(e=>splitPicks.includes(e.id)));
    buttons=`<button class="form-btn cancel" type="button" onclick="setSplitChoosing(false)">Cancel</button>
      <button class="form-btn confirm" type="button" onclick="splitEntries(splitPicks)"${splitPicks.length?'':' disabled'}>${splitPicks.length?`Split ${splitPicks.length} (${eur(total)})`:'Tick purchases'}</button>`;
  } else if(splitVisible.length){
    buttons=`<button class="form-btn confirm" type="button" onclick="splitEntries(splitVisible.map(e=>e.id))">Split all</button>
      <button class="form-btn cancel" type="button" onclick="setSplitChoosing(true)">Choose</button>`;
  }
  bar.innerHTML=(buttons?`<div class="form-btns">${buttons}</div>`:'')+(undo?`<button class="split-undo" type="button" onclick="undoCategorySplits(${jsArg(categoryId)})">Undo split</button>`:'');
  bar.hidden=!bar.innerHTML;
}
function setSplitChoosing(on){ splitPicks=on?[]:null; renderHistory(); }
function toggleSplitPick(id){
  if(!splitVisible.some(e=>e.id===id)) return;
  splitPicks=splitPicks.includes(id)?splitPicks.filter(x=>x!==id):[...splitPicks,id];
  renderHistory();
}
function splitMark(e,color){
  if(!splitPicks||!canSplit(e)) return `<div class="entry-dot" style="background:${color}"></div>`;
  const on=splitPicks.includes(e.id);
  return `<div class="split-tick${on?' on':''}" role="img" aria-label="${on?'Ticked':'Not ticked'}">${on?'✓':''}</div>`;
}
function splitMeta(e){ return e.split&&!e.isIncome?` · Split${e.split.paid?', paid':''} · full price ${eur(e.split.full)}`:''; }

// Edit page: a split purchase is edited by its full price
function renderSplitNote(entry){
  const note=document.getElementById('splitNote');
  note.hidden=!entry?.split;
  if(entry?.split) document.getElementById('splitNoteText').textContent=`This purchase is split${entry.split.paid?' and paid':''}. The amount above is the full price; your half is counted.`;
}
function removeEntrySplit(){
  const entry=DB.get(editingEntryYear,editingEntryMonth).find(e=>e.id===editingEntryId);
  if(!entry?.split||!confirm(`Undo this split? The purchase goes back to ${eur(entry.split.full)}.`)) return;
  changeSplits(editingEntryYear,editingEntryMonth,e=>e.id===entry.id?withoutSplit(e):e);
  cancelEntryEdit();
  toast('Split undone');
}
