// FIRESTORE TRANSACTIONS: both buyer and seller must confirm completion.
var cloudTransactionsLoading=false;
var cloudTransactionsLoaded=false;
var cloudTransactionsError='';

async function syncCloudTransactions(){
 if(!me||!me.uid||!window.firebaseDB||cloudTransactionsLoading)return;
 cloudTransactionsLoading=true;
 try{
  var refs=[];
  if(me.role==='admin'){
   var all=await window.firebaseGetDocs(window.firebaseCollection(window.firebaseDB,'transactions'));
   refs=all.docs;
  }else{
   var buyerQuery=window.firebaseQuery(window.firebaseCollection(window.firebaseDB,'transactions'),window.firebaseWhere('buyerUid','==',me.uid));
   var sellerQuery=window.firebaseQuery(window.firebaseCollection(window.firebaseDB,'transactions'),window.firebaseWhere('sellerUid','==',me.uid));
   var results=await Promise.all([window.firebaseGetDocs(buyerQuery),window.firebaseGetDocs(sellerQuery)]);
   var seen={};
   results.forEach(function(s){s.docs.forEach(function(d){if(!seen[d.id]){seen[d.id]=true;refs.push(d)}})});
  }
  var cloud=refs.map(function(d){
   var x=d.data();
   return {id:Number(x.localId)||Number(d.id)||0,firestoreId:d.id,item:Number(x.itemLocalId)||0,buyer:x.buyerUsername||'',seller:x.sellerUsername||'',buyerUid:x.buyerUid||'',sellerUid:x.sellerUid||'',buyerName:x.buyerName||'Student',sellerName:x.sellerName||'Student',productName:x.productName||'Item',productPhoto:x.productPhoto||((db.items.find(function(it){return String(it.firestoreId||'')===String(x.listingId||'')})||{}).photo)||'',listingId:x.listingId||'',price:Number(x.price)||0,loc:x.location||'',when:x.availableWhen||'',buyerMeetDate:x.buyerMeetDate||'',buyerMeetTime:x.buyerMeetTime||'',availableDate:x.availableDate||'',availableStart:x.availableStart||'',availableEnd:x.availableEnd||'',st:x.status||'pending',ts:x.createdAtMs||Date.now(),buyerCompleted:!!x.buyerCompleted,sellerCompleted:!!x.sellerCompleted,hiddenFor:Array.isArray(x.hiddenFor)?x.hiddenFor:[]};
  });
  var byId={};cloud.forEach(function(x){byId[x.firestoreId]=true});
  db.reqs=db.reqs.filter(function(r){return !r.firestoreId||!byId[r.firestoreId]});
  db.reqs=db.reqs.concat(cloud);
  cloudTransactionsLoaded=true;cloudTransactionsError='';save();
  if(window.paliRepairStuckSales)window.paliRepairStuckSales();
 }catch(err){
  console.error('Firestore transactions load failed:',err);
  cloudTransactionsError='Could not load transactions. Check Firestore transaction rules.';
 }finally{
  cloudTransactionsLoading=false;
  if(me&&(view==='inbox'||view==='admin'))render();
 }
}
window.syncCloudTransactions=syncCloudTransactions;

var buyRequestInProgress={};
window.buy=async function(id){
 var requestLock=String(me&&me.uid||'')+'_'+String(id);
 if(buyRequestInProgress[requestLock]){toast('Your buy request is being sent. Please wait.');return}
 var i=item(id);
 if(!me||!me.uid||!i){toast('Please log in again and refresh the marketplace.');return}
 if(!i.sellerUid||!i.firestoreId){toast('This listing is not synced with Firebase yet. Refresh the marketplace.');return}
 if(i.sellerUid===me.uid){toast('You cannot buy your own listing.');return}
 var selected=window.paliBuyerMeetSelection&&window.paliBuyerMeetSelection[String(id)];
 if(!selected){window.openBuyerMeetupPicker(id);return}
 if(!window.validateBuyerMeetSelection(i,selected)){delete window.paliBuyerMeetSelection[String(id)];toast('Choose a date and time within the seller availability.');window.openBuyerMeetupPicker(id);return}
 var existing=db.reqs.some(function(r){return r.item===id&&r.buyerUid===me.uid&&['pending','accepted'].indexOf(r.st)>=0});
 if(existing){toast('You already have an active request for this item.');return}
 var now=Date.now(),requestLocalId=now*1000+Math.floor(Math.random()*1000);
 var requestId=String(me.uid)+'_'+now+'_'+requestLocalId;
 var sellerRecord=user(i.seller);
 var sellerName=sellerRecord&&sellerRecord.name?sellerRecord.name:(i.seller||'Student');
 var data={localId:Number(requestLocalId),itemLocalId:Number(i.id),listingId:String(i.firestoreId),buyerUid:me.uid,buyerUsername:me.u,buyerName:me.name||me.u,sellerUid:i.sellerUid,sellerUsername:i.seller,sellerName:sellerName,productName:i.name,price:Number(i.price)||0,location:i.loc||'',availableWhen:i.when||'',availableDate:i.availabilityDate||i.meetupDate||'',availableStart:i.availabilityStart||i.meetupTime||'',availableEnd:i.availabilityEnd||'',productPhoto:i.photo||'',buyerMeetDate:selected.date,buyerMeetTime:selected.time,status:'pending',buyerCompleted:false,sellerCompleted:false,createdAtMs:now,updatedAtMs:now};
 buyRequestInProgress[requestLock]=true;
 try{
  await window.firebaseSetDoc(window.firebaseDoc(window.firebaseDB,'transactions',requestId),data);
  db.reqs.unshift({id:Number(requestLocalId),firestoreId:requestId,item:i.id,buyer:me.u,seller:i.seller,buyerUid:me.uid,sellerUid:i.sellerUid,buyerName:me.name,sellerName:sellerName,productName:i.name,productPhoto:i.photo||'',listingId:i.firestoreId,price:i.price,loc:i.loc,when:i.when,buyerMeetDate:selected.date,buyerMeetTime:selected.time,availableDate:i.availabilityDate||i.meetupDate||'',availableStart:i.availabilityStart||i.meetupTime||'',availableEnd:i.availabilityEnd||'',st:'pending',ts:now,buyerCompleted:false,sellerCompleted:false});
  save();
  delete window.paliBuyerMeetSelection[String(id)];
  var sellerAlertFailed=false,adminAlertFailed=false;
  try{await sendCloudNotification(PALI_ADMIN_UID,'Pending transaction: '+me.name+' wants to buy "'+i.name+'" from '+sellerName+'.',requestId)}catch(notifyErr){adminAlertFailed=true;console.error('Admin notification failed:',notifyErr)}
  try{await sendCloudNotification(i.sellerUid,me.name+' sent a buy request for "'+i.name+'".',requestId)}catch(notifyErr){sellerAlertFailed=true;console.error('Seller notification failed:',notifyErr)}
  var sh=$('sheet');if(sh)sh.remove();
  toast(sellerAlertFailed?'Buy request saved, but seller notification failed.':adminAlertFailed?'Buy request saved, but admin notification failed.':'Buy request sent. Seller and admin notified.');
  if(view==='inbox')render();
 }catch(err){console.error('Buy request save failed:',err);toast('Could not send request. Check Firestore transaction rules.');}
 finally{delete buyRequestInProgress[requestLock]}
};

window.resp=async function(id,ok){
 var r=db.reqs.find(function(x){return x.id===id||x.firestoreId===String(id)});
 if(!r){toast('Request not found. Refresh your Inbox.');return}
 if(!r.firestoreId){toast('This request is not stored in Firestore.');return}
 if(!me||me.uid!==r.sellerUid){toast('Only the seller can respond to this request.');return}
 if(r.st!=='pending'){toast('This request has already been reviewed. Refresh your Inbox.');return}
 var status=ok?'accepted':'declined';
 try{
  await window.firebaseUpdateDoc(
   window.firebaseDoc(window.firebaseDB,'transactions',r.firestoreId),
   {status:status,updatedAtMs:Date.now()}
  );
 }catch(err){
  console.error('Transaction status update failed:',err);
  toast('Request status update failed. Open Firestore Console and check the transaction document.');
  return;
 }
 r.st=status;
 save();
 var notificationFailed=false;
 try{
  await sendCloudNotification(
   r.buyerUid,
   ok?'Your request for "'+r.productName+'" was accepted. Meet at '+r.loc+' on '+(r.buyerMeetDate||'the agreed date')+' at '+(r.buyerMeetTime||'the agreed time')+'.':'Your request for "'+r.productName+'" was declined.',
   r.firestoreId
  );
 }catch(notifyErr){
  notificationFailed=true;
  console.error('Buyer notification failed after transaction status update:',notifyErr);
 }
 var refreshFailed=false;
 try{await syncCloudTransactions()}catch(syncErr){
  refreshFailed=true;
  console.error('Transaction refresh failed after seller response:',syncErr);
 }
 render();
 if(notificationFailed)toast('Request '+status+'. Status saved, but buyer notification failed.');
 else if(refreshFailed||cloudTransactionsError)toast('Request '+status+'. Status saved, but refreshing the Inbox failed.');
 else toast(ok?'Request accepted.':'Request declined.');
};

// When both buyer and seller have said yes, the deal is completed and the item is sold:
// the listing becomes "sold" (it leaves the marketplace) and other waiting buy requests are declined.
window.paliFinishSale=async function(r){
 var listingId=r.listingId||((item(r.item)||{}).firestoreId)||'';
 if(listingId){
  try{
   await window.firebaseUpdateDoc(window.firebaseDoc(window.firebaseDB,'listings',String(listingId)),{status:'sold',completedTransactionId:r.firestoreId});
  }catch(err){console.error('Could not mark listing as sold:',err)}
 }
 db.items.forEach(function(i){if((listingId&&i.firestoreId===listingId)||i.id===r.item)i.st='sold'});
 // Only the seller (or an admin) may decline other people's requests for this item.
 if(me&&(me.uid===r.sellerUid||me.role==='admin')){
  var others=db.reqs.filter(function(x){return x.firestoreId&&x.firestoreId!==r.firestoreId&&x.st==='pending'&&((listingId&&x.listingId===listingId)||(!x.listingId&&x.item===r.item))});
  for(var o of others){
   try{
    await window.firebaseUpdateDoc(window.firebaseDoc(window.firebaseDB,'transactions',o.firestoreId),{status:'declined',updatedAtMs:Date.now()});
    o.st='declined';
    try{await sendCloudNotification(o.buyerUid,'"'+(o.productName||r.productName)+'" was sold to another buyer. Your request was closed.',o.firestoreId)}catch(e){}
   }catch(err){console.warn('Could not close another request for the sold item:',err)}
  }
 }
 save();
};
// Repair deals where both sides confirmed but the deal was never marked completed (older bug).
var paliRepairing={};
window.paliRepairStuckSales=function(){
 if(!me||!me.uid)return;
 db.reqs.forEach(function(r){
  if(!r.firestoreId||r.st!=='accepted'||!r.buyerCompleted||!r.sellerCompleted||paliRepairing[r.firestoreId])return;
  if(!(me.uid===r.buyerUid||me.uid===r.sellerUid||me.role==='admin'))return;
  paliRepairing[r.firestoreId]=true;
  window.firebaseUpdateDoc(window.firebaseDoc(window.firebaseDB,'transactions',r.firestoreId),{status:'completed',updatedAtMs:Date.now()})
   .then(function(){r.st='completed';return window.paliFinishSale(r)})
   .then(function(){if(view==='inbox'||view==='admin')render()})
   .catch(function(err){console.warn('Could not complete a confirmed sale:',err)});
 });
};
window.confirmTransaction=async function(id){
 var r=db.reqs.find(function(x){return x.id===id||x.firestoreId===String(id)});
 if(!r||!r.firestoreId||!me){toast('Transaction not found. Refresh your Inbox.');return}
 var isBuyer=me.uid===r.buyerUid,isSeller=me.uid===r.sellerUid;
 if(!isBuyer&&!isSeller){toast('Only the buyer and seller can confirm this transaction.');return}
 // Read the latest copy first: the other person may have confirmed after this page loaded.
 try{
  var fresh=await window.firebaseGetDoc(window.firebaseDoc(window.firebaseDB,'transactions',r.firestoreId));
  if(fresh.exists()){var fx=fresh.data();r.st=fx.status||r.st;r.buyerCompleted=!!fx.buyerCompleted;r.sellerCompleted=!!fx.sellerCompleted}
 }catch(readErr){console.warn('Could not re-read the transaction; using the copy on this page.',readErr)}
 if(r.st==='completed'){await window.paliFinishSale(r);render();toast('This sale is already complete. The item is sold.');return}
 if(r.st!=='accepted'){toast('The seller must accept the request first.');return}
 var field=isBuyer?'buyerCompleted':'sellerCompleted';
 var both=(isBuyer?r.sellerCompleted:r.buyerCompleted);
 if(r[field]&&!both){toast('You have already confirmed completion. Waiting for the other person.');return}
 var changes={updatedAtMs:Date.now()};
 if(!r[field])changes[field]=true;
 if(both)changes.status='completed';
 try{
  await window.firebaseUpdateDoc(
   window.firebaseDoc(window.firebaseDB,'transactions',r.firestoreId),
   changes
  );
 }catch(err){
  console.error('Transaction completion confirmation update failed:',err);
  toast('Could not save confirmation. Open Firestore Console and check the transaction document.');
  return;
 }
 r[field]=true;
 if(both)r.st='completed';
 save();
 var notificationFailed=false;
 if(both){
  await window.paliFinishSale(r);
  try{
   var otherPartyUid=isBuyer?r.sellerUid:r.buyerUid;
   await sendCloudNotification(otherPartyUid,'Both sides confirmed. The transaction for "'+r.productName+'" is successful.',r.firestoreId);
  }catch(notifyErr){
   notificationFailed=true;
   console.error('Other party completion notification failed:',notifyErr);
  }
  try{
   await sendCloudNotification(PALI_ADMIN_UID,'Successful transaction: '+r.buyerName+' bought "'+r.productName+'" from '+r.sellerName+'.',r.firestoreId);
  }catch(adminNotifyErr){
   notificationFailed=true;
   console.error('Admin successful transaction notification failed:',adminNotifyErr);
  }
 }else{
  try{
   var otherUid=isBuyer?r.sellerUid:r.buyerUid;
   await sendCloudNotification(otherUid,(isBuyer?r.buyerName:r.sellerName)+' confirmed completion of "'+r.productName+'". Please confirm after the meet-up.',r.firestoreId);
  }catch(notifyErr){
   notificationFailed=true;
   console.error('Other party confirmation notification failed:',notifyErr);
  }
  try{
   await sendCloudNotification(PALI_ADMIN_UID,'Transaction update: one party confirmed "'+r.productName+'". Waiting for the other party.',r.firestoreId);
  }catch(adminNotifyErr){
   notificationFailed=true;
   console.error('Admin pending confirmation notification failed:',adminNotifyErr);
  }
 }
 var refreshFailed=false;
 try{await syncCloudTransactions()}catch(syncErr){
  refreshFailed=true;
  console.error('Transaction refresh failed after confirmation:',syncErr);
 }
 render();
 if(notificationFailed&&both)toast('Meet-up completed. Both confirmations saved, but one or more notifications failed.');
 else if(notificationFailed)toast('Confirmation saved. Waiting for the other person, but a notification failed.');
 else if(refreshFailed||cloudTransactionsError)toast(both?'Meet-up completed. Both confirmations saved, but Inbox refresh failed.':'Confirmation saved. Waiting for the other person. Inbox refresh failed.');
 else if(both)toast('Both confirmed. The item is now sold!');
 else toast('Confirmation saved. Waiting for the other person.');
};
window.sold=function(id){window.confirmTransaction(id)};

window.paliInboxSection=window.paliInboxSection||'notifications';
window.setInboxSection=function(section){window.paliInboxSection=section;render()};
window.vInbox=function(){
 var ns=db.notes.filter(function(n){return n.to===me.u});
 function hiddenForMe(r){return r.st==='completed'&&Array.isArray(r.hiddenFor)&&r.hiddenFor.indexOf(me.uid)>=0;}
 var inc=db.reqs.filter(function(r){return (r.sellerUid===me.uid||r.seller===me.u)&&!hiddenForMe(r)});
 var out=db.reqs.filter(function(r){return (r.buyerUid===me.uid||r.buyer===me.u)&&!hiddenForMe(r)});
 var pendingInc=inc.filter(function(r){return r.st==='pending'}).length;
 var pendingOut=out.filter(function(r){return r.st==='pending'}).length;
 var active=inc.concat(out.filter(function(r){return !inc.some(function(x){return x.id===r.id})})).filter(function(r){return r.st==='accepted'||r.st==='completed'});
 function badge(n){return n?'<span class="pali-inbox-badge">'+n+'</span>':''}
 var sections=[['notifications','Notifications',unread()],['buy','My Buy Requests',pendingOut],['selling','Selling Requests',pendingInc],['transactions','Transactions',active.length]];
 var nav='<div class="pali-user-inbox-tabs">'+sections.map(function(x){return'<button type="button" class="'+(window.paliInboxSection===x[0]?'active':'')+'" onclick="setInboxSection(\''+x[0]+'\')">'+x[1]+badge(x[2])+'</button>'}).join('')+'</div>';
 function card(r,incoming){
  var name=r.productName||((item(r.item)||{}).name)||'Item';
  var other=incoming?(r.buyerName||r.buyer):(r.sellerName||r.seller),status=r.st||'pending',actions='';
  if(incoming&&status==='pending')actions='<div class="acts"><button class="btn sm" onclick="resp('+r.id+',true)">Accept</button><button class="btn bad sm" onclick="resp('+r.id+',false)">Decline</button></div>';
  if(status==='accepted'){
   var done=me.uid===r.buyerUid?r.buyerCompleted:r.sellerCompleted;
   var label=me.uid===r.buyerUid?'I received the item, confirm':'Meet-up completed, confirm';
   actions='<p class="sm-t">Meet at '+esc(r.loc||'the agreed campus location')+' on '+esc(r.buyerMeetDate||'the agreed date')+' at '+esc(r.buyerMeetTime||'the agreed time')+'. Pay and hand over in person.</p>';
   if(done)actions+='<p class="sm-t">You confirmed. Waiting for the other person.</p>';
   else actions+='<button class="btn sm" onclick="confirmTransaction('+r.id+')">'+label+'</button>';
  }
  if(status==='completed')actions='<p class="sm-t">Both parties confirmed. Successful transaction.</p>'+(me.role!=='admin'&&r.firestoreId?'<div class="acts"><button class="btn bad sm" onclick="hideCompletedTransaction(\''+r.firestoreId+'\')">Delete from my Inbox</button></div>':'');
  if(status==='declined')actions='<p class="sm-t">This request was declined.</p>';
  var photo=r.productPhoto||((item(r.item)||{}).photo)||'';var photoView=photo?'<button type="button" class="pali-tx-photo" data-title="'+esc(name)+'" onclick="viewTransactionPhoto(this.querySelector(\'img\').src,this.dataset.title)"><img src="'+esc(photo)+'" alt="Product photo"></button>':'';var appointment=(r.buyerMeetDate||r.buyerMeetTime)?'<div class="sm-t">Requested meet-up: '+esc(r.buyerMeetDate||'')+' '+esc(r.buyerMeetTime||'')+'</div>':'';return '<div class="card">'+photoView+'<div class="row"><b>'+esc(name)+'</b><span class="tag '+(status==='completed'?'approved':status==='declined'?'declined':'pending')+'">'+esc(status)+'</span></div><div class="sm-t">'+(incoming?'Buyer: ':'Seller: ')+esc(other)+'<br>Price: '+peso(r.price||0)+'</div>'+appointment+actions+'</div>';
 }
 var h='<h2>Inbox</h2>'+nav;
 if(cloudTransactionsError)h+='<p class="err">'+esc(cloudTransactionsError)+'</p>';
 if(!cloudTransactionsLoaded)h+='<p class="sm-t">Loading your transactions...</p>';
 if(window.paliInboxSection==='notifications')h+='<h3>Notifications ('+ns.length+')</h3>'+(ns.length?ns.map(function(n){return'<div class="card" style="padding:10px 14px">'+esc(n.text)+'</div>'}).join(''):'<p class="sm-t">No notifications yet.</p>');
 else if(window.paliInboxSection==='buy')h+='<h3>My Buy Requests ('+out.length+')</h3>'+(out.length?out.map(function(r){return card(r,false)}).join(''):'<p class="sm-t">You have not requested anything.</p>');
 else if(window.paliInboxSection==='selling')h+='<h3>Selling Requests ('+inc.length+')</h3>'+(inc.length?inc.map(function(r){return card(r,true)}).join(''):'<p class="sm-t">No requests for your items yet.</p>');
 else h+='<h3>Transactions ('+active.length+')</h3>'+(active.length?active.map(function(r){return card(r,inc.some(function(x){return x.id===r.id}))}).join(''):'<p class="sm-t">No active or completed transactions.</p>');
 return h;
};

var baseAdminViewForTransactions=window.vAdmin;
window.vAdmin=function(){
 var h=baseAdminViewForTransactions();
 var pending=db.reqs.filter(function(r){return r.st==='pending'||r.st==='accepted'});
 var successful=db.reqs.filter(function(r){return r.st==='completed'&&!(Array.isArray(r.hiddenFor)&&r.hiddenFor.indexOf(me.uid)>=0);});
 var pendingPostings=db.items.filter(function(i){return i.st==='pending'}).length;
 var newAccounts=typeof pendingUsers!=='undefined'?pendingUsers.length:0;
 var overview='<div class="card"><h3>Admin Overview</h3><div class="row"><div><b>'+pendingPostings+'</b><div class="sm-t">Pending postings</div></div><div><b>'+newAccounts+'</b><div class="sm-t">New accounts</div></div></div><div class="row" style="margin-top:12px"><div><b>'+pending.length+'</b><div class="sm-t">Pending transactions</div></div><div><b>'+successful.length+'</b><div class="sm-t">Successful transactions</div></div></div></div>';
 function txCard(r){var adminActions=r.st==='completed'&&r.firestoreId?'<div class="acts"><button class="btn alt sm" onclick="removeCompletedFromAdminInbox(\''+r.firestoreId+'\')">Remove from my Inbox</button></div>':'';var name=r.productName||((item(r.item)||{}).name)||'Item';var photo=r.productPhoto||((item(r.item)||{}).photo)||'';var photoView=photo?'<button type="button" class="pali-tx-photo" data-title="'+esc(name)+'" onclick="viewTransactionPhoto(this.querySelector(\'img\').src,this.dataset.title)"><img src="'+esc(photo)+'" alt="Product photo"></button>':'';var appointment=(r.buyerMeetDate||r.buyerMeetTime)?'<br>Buyer meet-up: '+esc(r.buyerMeetDate||'')+' '+esc(r.buyerMeetTime||''):'';return '<div class="card">'+photoView+'<div class="row"><b>'+esc(name)+'</b><span class="tag '+(r.st==='completed'?'approved':'pending')+'">'+esc(r.st)+'</span></div><div class="sm-t">Buyer: '+esc(r.buyerName||r.buyer)+'<br>Seller: '+esc(r.sellerName||r.seller)+'<br>Price: '+peso(r.price||0)+appointment+'<br>Buyer confirmed: '+(r.buyerCompleted?'Yes':'No')+'<br>Seller confirmed: '+(r.sellerCompleted?'Yes':'No')+'<br>'+new Date(r.ts).toLocaleString()+'</div>'+adminActions+'</div>'}
 var completedControls=successful.length?'<div class="acts"><button class="btn alt sm" onclick="removeAllCompletedFromAdminInbox()">Remove completed from my Inbox</button></div>':'';var sections='<h3>Pending transactions ('+pending.length+')</h3>'+(pending.length?pending.map(txCard).join(''):'<p class="sm-t">No pending transactions.</p>')+'<h3>Successful transactions ('+successful.length+')</h3>'+completedControls+(successful.length?successful.map(txCard).join(''):'<p class="sm-t">No successful transactions yet.</p>');
 h=h.replace('<h2>Admin control</h2>','<h2>Admin control</h2>'+overview+sections);
 if(!cloudTransactionsLoaded)h+='<p class="sm-t">Loading transaction records...</p>';
 if(cloudTransactionsError)h+='<p class="err">'+esc(cloudTransactionsError)+'</p>';
 return h;
};

var oldAdminCountForTransactions=window.adminCount;
window.adminCount=function(){return oldAdminCountForTransactions()+db.reqs.filter(function(r){return (r.st==='pending'||r.st==='accepted')&&!r.adminSeen}).length};
var oldRenderForTransactions=window.render;
window.render=function(){oldRenderForTransactions();if(me&&me.uid&&!cloudTransactionsLoaded&&!cloudTransactionsLoading)syncCloudTransactions()};
var oldGoForTransactions=window.go;
window.go=function(v){oldGoForTransactions(v);if(me&&me.uid&&(v==='inbox'||v==='admin'))syncCloudTransactions()};

// Clear account-specific cloud data when another student signs in or signs out.
var previousLoginForTransactions=window.login;
window.login=async function(){
 cloudTransactionsLoaded=false;cloudTransactionsError='';
 db.reqs=db.reqs.filter(function(r){return !r.firestoreId});
 cloudListingsLoaded=false;cloudListingsError='';
 await previousLoginForTransactions();
 if(me&&me.uid)await syncCloudTransactions();
};
var previousLogoutForTransactions=window.logout;
window.logout=async function(){
 await previousLogoutForTransactions();
 cloudTransactionsLoaded=false;cloudTransactionsError='';
 cloudListingsLoaded=false;cloudListingsError='';
 db.reqs=db.reqs.filter(function(r){return !r.firestoreId});
};

// Keep the on-screen instructions consistent with the two-party confirmation flow.
if(window.HELP&&HELP.buy)HELP.buy[1]='Open an item and tap Send buy request. The seller can accept or decline. If accepted, meet inside the campus and pay in person. After the handover, both buyer and seller must confirm completion before the transaction becomes successful.';
if(window.HELP&&HELP.sell)HELP.sell[1]='Post your item and wait for admin approval. When a buyer sends a request, accept or decline it in Inbox. After the meet-up and handover, confirm completion in Inbox. The transaction becomes successful only after the buyer also confirms.';
var originalSellViewForTransactions=window.vSell;
window.vSell=function(){return originalSellViewForTransactions().replace(/<button class="btn sm" onclick="sold\(\d+\)">Mark as sold<\/button>/g,'')};
