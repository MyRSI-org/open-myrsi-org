// The one page a visitor gets until the site is open. It carries all it needs: no other site, no code of the app, nothing about the
// organisation. The script is stamped with the answer's own nonce, writes text only as text, and asks lib/setup/door.ts for the rest.

import { ICONS, RINGS, STYLE } from './pageLook.js';

/** Runs in the page. Written as plain JavaScript text: it is no part of the app's own bundle. */
const SCRIPT = `
(function(){
'use strict';
var licenceSha=document.body.getAttribute('data-licence');
var root=document.getElementById('app'),last='',texts={},said='',busy=false,openText=false,timer=null,st=null;
function el(tag,props){var n=document.createElement(tag);for(var k in props||{}){if(k==='text')n.textContent=props[k];else if(k==='on')for(var e in props.on)n.addEventListener(e,props.on[e]);else if(props[k]===true)n.setAttribute(k,'');else if(props[k]!==false&&props[k]!=null)n.setAttribute(k,props[k]);}
 for(var i=2;i<arguments.length;i++){var c=arguments[i];if(c)(Array.isArray(c)?c:[c]).forEach(function(x){if(x)n.appendChild(typeof x==='string'?document.createTextNode(x):x);});}return n;}
function p(t,c){return el('p',{text:t,class:c});}
function button(t,go,look){return el('button',{type:'button',text:t,class:look||null,disabled:busy,on:{click:go}});}
function ask(path,body){return fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json','X-MyRSI-Setup':'1'},body:JSON.stringify(body||{})}).then(function(r){return r.json().catch(function(){return {};}).then(function(b){if(!r.ok)throw new Error(b.message||'That did not work. Try again.');return b;});},function(){throw new Error('The server did not answer. Try again.');});}
function act(path,body,then){if(busy)return;busy=true;said='';draw(true);ask(path,body).then(function(b){busy=false;if(then)then(b);else take(b);},function(e){busy=false;said=e.message;draw(true);});}
function text(name){if(texts[name]!==undefined)return texts[name];texts[name]='';fetch('/setup/'+name,{cache:'no-store'}).then(function(r){if(!r.ok)throw 0;return r.text();}).then(function(t){texts[name]=t;draw(true);},function(){delete texts[name];setTimeout(function(){draw(true);},3000);});return '';}
function box(name,label){var a=el('textarea',{readonly:true,'aria-label':label,spellcheck:'false'});a.value=text(name)||'Loading';return a;}
function copyFrom(area,b){function yes(){b.textContent='Copied';setTimeout(function(){b.textContent='Copy';},2500);}
 function old(){area.focus();area.select();area.setSelectionRange(0,area.value.length);try{if(document.execCommand('copy'))yes();else b.textContent='Select the text and copy it';}catch(e){b.textContent='Select the text and copy it';}}
 if(navigator.clipboard&&window.isSecureContext)navigator.clipboard.writeText(area.value).then(yes,old);else old();}
function waiting(t){return [t?p(t,'soft'):null,el('div',{class:'bar',role:'progressbar','aria-label':'Working'},el('i'))];}
/* What a long step ends with. */
function foot(){return el('div',{class:'foot'},[].slice.call(arguments));}
function problem(t){return t?el('p',{class:'bad',role:'alert',text:t}):null;}
var BACK=[['copy','Try it on a copy first','A second Supabase project with your data in it, if you can.'],['save','Make a backup','In Supabase, open Database, then Backups. On a free project, the upgrade guide shows another way.'],['code','Changed the code or the database yourself?','We cannot account for what you changed.'],['back','You can go back','Stop this version, run v16-undo.sql in the SQL editor and start the version you had. The undo file is in the same release. It works for about a month.']];
function icon(n){var i=document.getElementById('icon-'+n).cloneNode(true);i.removeAttribute('id');return i;}

/* Which steps there are, and which is the current one: a ring for each. A state outside the steps has plain rings. */
var UP=['Supabase','Sign in','Licence','Backup','Check','Upgrade','Ready'],NEW=['Supabase','Code','Licence','Check','Install','Ready'],HAND=['Supabase','Sign in','Licence','Ready'];
var kind=null,hand=false,seen=false; /* kept: not every answer says which way the site was set up */
function steps(s){
 if(s.kind)kind=s.kind;
 if(s.state==='starting'||s.state==='unreadable'||(s.weakKeys||[]).length)return null;
 if(s.needsAgreement){hand=true;return {all:HAND,at:s.me?2:1};}
 if(hand)return {all:HAND,at:s.state==='ready'?4:3};
 if(s.state==='finishing'&&!seen)return null;
 seen=true;
 var up=kind!=='install',all=up?UP:NEW,at=function(n){return {all:all,at:all.indexOf(n)};},last=up?'Upgrade':'Install';
 if(s.state==='ready')return {all:all,at:all.length};
 if(s.state==='finishing')return at(last);
 if(!s.door&&!s.working)return at('Supabase');
 if(!s.me)return s.working?at(last):{all:all,at:1};
 if(s.job)return at(s.job.act==='check'?'Check':last);
 if(!s.agreed)return at('Licence');
 if(up&&!s.backup)return at('Backup');
 return at(s.checked?last:'Check');}
function rings(s){var w=steps(s),side=document.getElementById('side'),n=w?w.all.length:7,at=w?w.at:-1,gap=212/(n-1);
 side.setAttribute('class','side'+(s.job||s.working||s.state==='starting'||s.state==='finishing'?' busy':''));
 var ring=side.querySelectorAll('.step-ring'),dot=side.querySelectorAll('.dot'),name=side.querySelectorAll('.name');
 for(var i=0;i<7;i++){var on=i<n,look=!w?'':i<at?' done':i===at?' now':'',r=78+i*gap,up=-66+i*176/(n-1),x=96+Math.sqrt(r*r-up*up),y=400+up; /* each name on a line of its own */
  ring[i].setAttribute('class','ring step-ring'+look+(on?'':' gone'));ring[i].setAttribute('r',String(r));
  dot[i].setAttribute('class','dot'+look+(on&&w?'':' gone'));dot[i].setAttribute('cx',String(x));dot[i].setAttribute('cy',String(y));dot[i].setAttribute('r',i===at?'7':'5');
  name[i].setAttribute('class','name'+look+(on&&w?'':' gone'));name[i].setAttribute('x',String(x+14));name[i].setAttribute('y',String(y+6));name[i].textContent=on&&w?w.all[i]:'';}
 return w&&at<n?el('p',{class:'step',text:'Step '+(at+1)+' of '+n}):null;}

function weakKeys(s){var one=s.weakKeys.length===1;
 return [el('h1',{text:one?'Change one setting first':'Change two settings first'}),p('Nothing has been set up yet. '+(one?'This key in the settings of your server is':'These keys in the settings of your server are')+' too easy to guess, and whoever guesses it could take over your site.'),
 el('ul',{class:'notes'},s.weakKeys.map(function(n){return el('li',{text:n});})),
 el('ol',{class:'how'},el('li',{text:'Make 64 random letters and digits. A password manager can do it, or this command: openssl rand -hex 32'}),el('li',{text:one?'Put it in that setting. Use it nowhere else.':'Put it in the first setting, and make another one for the second.'}),el('li',{text:'Restart the server and come back here.'}))];}

function paste(s){var area=box('setup.sql','The text to copy');var b=button('Copy',function(){copyFrom(area,b);});
 return [el('h1',{text:'One step in Supabase'}),p('This site is being set up. If you run it, do this once. If you do not, come back later.'),
 el('ol',{class:'how'},el('li',{text:'Copy the text below.'}),el('li',{text:'Open your project in Supabase, then the SQL Editor, and start a new query.'}),el('li',{text:'Paste it and press Run. If Supabase warns you about it, that is expected: run it.'}),el('li',{text:'Come back here.'})),
 p(s.kind==='upgrade'?'It changes none of your data. It only lets this server do the upgrade when an admin says so.':'It only lets this server set up the database when you say so.','soft'),
 area,foot(el('div',{class:'row'},b,button('I have run it',function(){act('/setup/look',{},function(n){take(n);if(!n.door&&n.state===s.state){said='The database does not have it yet. Supabase can take a moment. This page looks again by itself every 30 seconds.';draw(true);}});},'quiet')),problem(said))];}

function codeForm(why){var i=el('input',{type:'text',name:'code',autocomplete:'one-time-code',autocapitalize:'characters',spellcheck:'false',maxlength:'40',placeholder:'SETUP-XXXXXXXXXXXXXXXX','aria-label':'Setup code'});
 return [p(why),el('form',{on:{submit:function(e){e.preventDefault();var c=i.value.trim();if(!c)return;act('/setup/code',{code:c},function(n){if(n.kind==='install')try{sessionStorage.setItem('myrsi_setup_code',c.toUpperCase());}catch(x){}take(n);});}}},i,el('div',{class:'row'},el('button',{type:'submit',text:'Continue',disabled:busy})))];}
function signIn(s){
 if(s.kind==='install')return [el('h1',{text:'Set up MyRSI'}),problem(said)].concat(codeForm('Your server printed a one-time code in its console, the same place its log is. Enter it to begin. Later, the first Discord account that uses it becomes the admin.'));
 var out=[el('h1',{text:s.needsAgreement?'One thing left':'Your site is ready to upgrade'}),p(s.needsAgreement?'An admin has to agree to the licence before the site opens.':'An admin of this organisation can start it.')];
 if(said)out.push(problem(said));
 if(s.discord)out.push(el('div',{class:'row'},button('Sign in with Discord',function(){act('/setup/sign-in',{},function(n){location.href=n.go;});},'discord')));
 out.push(p('Not an admin? Ask your org\\u2019s admin.','soft'));
 out.push(el('details',{open:!s.discord||openText},el('summary',{text:'Sign in with a code instead'}),codeForm('If you cannot sign in with Discord, use the one-time code in the console of your server, the same place its log is.')));
 return out;}

/* The licence as it is published, drawn as text: headings, paragraphs and bold, every word of it. */
function bold(line,into){line.split('**').forEach(function(x,i){if(x)into.appendChild(i%2?el('b',{text:x}):document.createTextNode(x));});return into;}
function terms(t){var out=[];t.replace(/\\*\\*\\*/g,'**').replace(/\\[([^\\]]+)\\]\\(#[^)]*\\)/g,'$1').replace(/\\x60/g,'').split(/\\n\\s*\\n/).forEach(function(part){part=part.trim();if(!part||/^-{3,}$/.test(part))return;
 var head=/^#+ (.*)$/.exec(part);if(head){out.push(el('h2',{text:head[1]}));return;}
 var quote=/^> /.test(part);out.push(bold(part.replace(/^> ?/gm,'').replace(/^<(\\S+)>$/,'$1').replace(/\\n/g,' '),el('p',{class:quote?'quote':null})));});return out;}
function licence(s){var t=text('licence');var tick=el('input',{type:'checkbox',id:'agree'});var go=button('Continue',function(){if(!tick.checked){said='Tick the box to agree, or close this page.';draw(true);return;}act('/setup/agree',{agree:true,text:licenceSha});});
 return [el('h1',{text:'The licence'}),p('MyRSI is free for any noncommercial use. Please read the terms.'),el('div',{class:'terms',role:'region','aria-label':'The licence'},t?terms(t):p('Loading')),
 foot(el('label',{class:'tick',for:'agree'},tick,el('span',{text:'I have read the licence and I agree to it.'})),problem(said),el('div',{class:'row'},t?go:null))];}

function backup(){var tick=el('input',{type:'checkbox',id:'backup'});
 return [el('h1',{text:'Before you upgrade'}),el('div',{},BACK.map(function(t){return el('div',{class:'fact'},icon(t[0]),el('div',{},el('b',{text:t[1]}),el('span',{text:t[2]})));})),foot(el('label',{class:'tick',for:'backup'},tick,el('span',{text:'I have a backup.'})),problem(said),
 el('div',{class:'row'},button('Continue',function(){if(!tick.checked){said='Tick the box when you have a backup.';draw(true);return;}act('/setup/backup',{backup:true});})))];}

function running(s){var j=s.job,t=j.part==='sending'?'Sending the database file to your database.':j.part==='asking'?'The database has not answered yet. This page is finding out what happened.':j.act==='check'?'Running everything on your real data, then putting it all back. This can take a few minutes.':'Running. This can take a few minutes. It is all or nothing, so closing this page does no harm.';
 return [el('h1',{text:j.act==='check'?'Checking':s.kind==='upgrade'?'Upgrading':'Installing'})].concat(waiting(t));}

function go(s){var up=s.kind==='upgrade';
 if(!s.checked)return [el('h1',{text:up?'Check my data':'Check the database'}),p(up?'This runs the whole upgrade on your real data and then puts everything back. Nothing is changed. If something in your data stands in the way, it says what.':'This runs the whole install and then puts everything back, to see that it will work.'),
  s.refusal?problem((s.refusal.act==='run'?'It did not go through.\\n':'')+s.refusal.words):null,problem(said),s.refusal&&/not the one this setup was made for/.test(s.refusal.words)?p('The setup text in your database may be from another release. Copy the one below, run it in the SQL Editor, and check again.'):null,
  s.refusal&&/not the one this setup was made for/.test(s.refusal.words)?box('setup.sql','The text to copy'):null,
  s.noDiscordKeys?p('This server has no Discord keys yet. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in its settings, or nobody can sign in afterwards.','bad'):null,
  el('div',{class:'row'},button(s.refusal?'Check again':up?'Check my data':'Check the database',function(){act('/setup/check');}))];
 return [el('h1',{text:up?'Upgrade to v16':'Install MyRSI'}),el('p',{class:'good',text:'The check went well. Nothing was changed.'}),
  up?p('Make sure the old version is stopped. Members can come back as soon as this is done.'):p('This makes the tables MyRSI needs.'),problem(said),
  s.noDiscordKeys?p('This server has no Discord keys yet. Set DISCORD_CLIENT_ID and DISCORD_CLIENT_SECRET in its settings, or nobody can sign in afterwards.','bad'):null,
  el('div',{class:'row'},button(up?'Upgrade to v16':'Install',function(){act('/setup/run');}))];}

function finishing(s){var names={done:'Done',doing:'Working',failed:'Trying again',waiting:'Next'};
 var out=[el('h1',{text:s.stuck?'Almost there':'Finishing the setup'})].concat(waiting(s.stuck?null:'The site opens by itself when this is done.'));
 if(s.stuck)out.push(problem(s.stuck+' It is tried again by itself.'),p(s.me?'If it does not clear, the reason is in the log of your server.':'If you run this site, the reason is in the log of your server.','soft'));
 if(s.steps&&s.steps.length)out.push(el('ul',{class:'parts'},s.steps.map(function(x){return el('li',{},el('span',{text:x.words}),el('b',{class:x.state,text:names[x.state]}));})));
 return out;}

function ready(){var notes=(st&&st.notes)||[];if(!notes.length){location.replace('/');return waiting('Opening MyRSI.');}
 return [el('h1',{text:'MyRSI v16 is ready'}),p('A few things in your data had to change to fit. Your admins can read this again in the console.'),el('ul',{class:'notes'},notes.map(function(t){return el('li',{text:t});})),foot(el('div',{class:'row'},button('Open MyRSI',function(){location.replace('/');})))];}

function what(s){
 if(s.state==='ready')return ready();
 if(s.state==='starting')return [el('h1',{text:'Starting up'})].concat(waiting('This page opens the site by itself.'));
 if(s.state==='unreadable')return [el('h1',{text:'MyRSI cannot reach its database'}),p('It tries again by itself, and this page opens the site as soon as it can.')].concat(waiting(null),[p('If you run this site: check that your Supabase project is running and not paused, and that SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are right. The log of your server says more.','soft')]);
 if((s.weakKeys||[]).length)return weakKeys(s);
 if(s.needsAgreement)return s.me?licence(s):signIn(s);
 if(s.state==='finishing')return finishing(s);
 if(!s.door&&!s.working)return paste(s);
 if(!s.me)return s.working?[el('h1',{text:'The setup is running'})].concat(waiting('This page opens the site by itself.')):signIn(s);
 if(s.job)return running(s);
 if(!s.agreed)return licence(s);
 if(s.kind==='upgrade'&&!s.backup)return backup();
 return go(s);}

/* Where the keyboard was, by what it was on: a redraw gives it back, a new step puts it on the new title. */
var held=null;
function mark(e){return e.tagName+'|'+(e.id||e.getAttribute('aria-label')||(e.tagName==='H1'?'':e.textContent));}
function hold(){var a=document.activeElement;if(a&&a!==root&&root.contains(a))held={mark:mark(a),from:a.selectionStart,to:a.selectionEnd};}
function give(h,same){if(!held||!h)return;var to=null;if(same)root.querySelectorAll('h1,button,input,textarea,summary').forEach(function(e){if(!to&&mark(e)===held.mark)to=e;});else to=h;
 if(!to){held=null;return;}if(to.disabled)return;if(to===h)h.setAttribute('tabindex','-1');to.focus({preventScroll:true});if(to.type==='text'&&held.from!=null)to.setSelectionRange(held.from,held.to);held=null;}
/* Drawn again only when something changed, so nothing typed, ticked or scrolled is lost. */
function draw(force){if(!st)return;var now=JSON.stringify([st,said,busy]);if(!force&&now===last)return;last=now;hold();var ticks={};root.querySelectorAll('input').forEach(function(i){ticks[i.id||i.name]=i.type==='checkbox'?i.checked:i.value;});var top=window.pageYOffset||0,d=root.querySelector('details');if(d)openText=d.open;
 var was=root.querySelector('h1'),old=was&&was.textContent,step=rings(st);root.textContent='';if(step)root.appendChild(step);what(st).forEach(function(n){if(n)root.appendChild(n);});
 var h=root.querySelector('h1');root.setAttribute('class','card'+(h&&h.textContent!==old?' fresh':''));
 root.querySelectorAll('input').forEach(function(i){var v=ticks[i.id||i.name];if(v!==undefined){if(i.type==='checkbox')i.checked=v;else i.value=v;}});/* The same step stays where it was read; the next one starts at its top. */
 if(top>0)window.scrollTo(0,h&&h.textContent===old?top:0);give(h,!!h&&h.textContent===old);}
function where(s){var w=s&&steps(s);return s?JSON.stringify([s.state,w&&w.at]):'';}
/* What went wrong belongs to its step: it does not follow to the next one. */
function take(s){if(st&&where(st)!==where(s))said='';st=s;draw(false);plan();}
function plan(){clearTimeout(timer);if(st&&st.state==='ready')return;timer=setTimeout(poll,!st?1500:st.job||st.state==='finishing'||st.state==='starting'?2000:10000);}
function poll(){if(busy)return plan();fetch('/setup/state',{credentials:'same-origin',cache:'no-store'}).then(function(r){if(!r.ok)throw 0;return r.json();}).then(function(s){if(busy)return plan();take(s);},plan);}

var q=new URLSearchParams(location.search),c=q.get('code'),state=q.get('state');
if(q.get('error')||(c&&state))history.replaceState(null,'','/');
if(c&&state){root.textContent='';waiting('Signing you in.').forEach(function(n){root.appendChild(n);});busy=true;ask('/setup/signed-in',{code:c,state:state}).then(function(s){busy=false;take(s);},function(e){busy=false;said=e.message;poll();});}
else poll();
})();
`;

export function setupPage(nonce: string, licenceSha256: string): string {
    const safe = /^[A-Za-z0-9+/=]{1,64}$/.test(nonce) ? nonce : '';
    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>MyRSI setup</title>
<style>${STYLE}</style>
</head>
<body data-licence="${licenceSha256}">
${ICONS}
<main>
${RINGS}
<div class="stage"><div class="card" id="app">
<h1>MyRSI is not open yet</h1>
<p>This page looks again by itself.</p>
<noscript><p>Turn on JavaScript for this page, or come back in a few minutes.</p></noscript>
</div></div>
</main>
<script nonce="${safe}">${SCRIPT}</script>
</body>
</html>
`;
}
