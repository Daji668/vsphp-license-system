/* UI-only source analysis. Transform and obfuscation execute only on the central engine. */
(function (global) {
  'use strict';
  const extensions = new Set(['m', 'mm', 'c', 'cc', 'cpp', 'cxx', 'swift', 'h', 'hpp']);
  function extension(name) { const value = String(name || '').split('.').pop().toLowerCase(); return extensions.has(value) ? value : ''; }
  function language(name, source) {
    const ext = extension(name);
    if (ext === 'swift') return 'swift';
    if (['cc', 'cpp', 'cxx'].includes(ext)) return 'cpp';
    if (ext === 'c') return 'c';
    if (ext === 'mm') return 'objcpp';
    if (ext === 'm') return 'objc';
    if (ext === 'h' || ext === 'hpp') {
      const objc = /@(?:interface|implementation|protocol|class)\b/.test(source || ''), cpp = ext === 'hpp' || /\b(?:namespace|template|class)\s+[\w:]|std\s*::|extern\s+"C"/.test(source || '');
      return objc ? cpp ? 'objcpp' : 'objc' : cpp ? 'cpp' : 'c';
    }
    return /\bfunc\s+[\p{L}_][\p{L}\p{N}_]*\s*[<(]/u.test(source || '') ? 'swift' : 'objc';
  }
  function filename(name) {
    const value = String(name || '').normalize('NFC');
    if (!value || value.length > 160 || /[\\/\x00-\x1f\x7f]/.test(value) || value === '.' || value === '..' || !extension(value)) throw new Error('文件名须保留 .m / .mm / .swift / .c / .cc / .cpp / .cxx / .h / .hpp 后缀，不能包含路径。');
    return value;
  }
  function scan(source) {
    const chars = source.split(''), literals = [], preprocessors = [], attributes = [];
    const blank = (start, end) => { for (let p = start; p < end; p++) if (chars[p] !== '\n' && chars[p] !== '\r') chars[p] = ' '; };
    function quotedEnd(quoteAt, hashes) {
      const quote=source[quoteAt],triple=quote==='"'&&source.startsWith('"""',quoteAt),finish=(triple?'"""':quote)+(hashes||'');
      let p=quoteAt+(triple?3:1),escape='\\'+(hashes||'');
      while(p<source.length){
        if(source.startsWith(finish,p))return p+finish.length;
        if(source.startsWith(escape,p)){
          p+=escape.length;
          if(quote==='"'&&source[p]==='('){p=interpolationEnd(p+1);continue;}
          if(p<source.length)p++;continue;
        }
        p++;
      }
      throw new Error('源码含未闭合字符串。');
    }
    function interpolationEnd(p) {
      let depth=1;
      while(p<source.length){
        if(source.startsWith('//',p)){const end=source.indexOf('\n',p+2);p=end<0?source.length:end;continue;}
        if(source.startsWith('/*',p)){p+=2;let comments=1;while(p<source.length&&comments){if(source.startsWith('/*',p)){comments++;p+=2;}else if(source.startsWith('*/',p)){comments--;p+=2;}else p++;}continue;}
        const raw=/^(#+)"/.exec(source.slice(p));
        if(raw){p=quotedEnd(p+raw[1].length,raw[1]);continue;}
        if(source[p]==='"'||source[p]==="'"){p=quotedEnd(p,'');continue;}
        if(source[p]==='(')depth++;else if(source[p]===')'&&--depth===0)return p+1;
        p++;
      }
      throw new Error('Swift 字符串插值未闭合。');
    }

    let i = 0;
    while (i < source.length) {
      if (source.startsWith('//', i)) { let end = source.indexOf('\n', i); if (end < 0) end = source.length; blank(i, end); i = end; continue; }
      if (source.startsWith('/*', i)) {
        const start = i; i += 2; let depth = 1;
        while (i < source.length && depth) { if (source.startsWith('/*', i)) { depth++; i += 2; } else if (source.startsWith('*/', i)) { depth--; i += 2; } else i++; }
        if (depth) throw new Error('源码含未闭合注释。'); blank(start, i); continue;
      }
      const rawC = /^(?:u8|u|U|L)?R"([^ ()\\\t\r\n]{0,16})\(/.exec(source.slice(i));
      if (rawC) { const start = i, finish = ')' + rawC[1] + '"', end = source.indexOf(finish, i + rawC[0].length); if (end < 0) throw new Error('C++ 原始字符串未闭合。'); i = end + finish.length; blank(start, i); continue; }
      const swiftRaw = /^(#+)"/.exec(source.slice(i));
      if(swiftRaw){const start=i;i=quotedEnd(i+swiftRaw[1].length,swiftRaw[1]);blank(start,i);continue;}
      const objc = source[i] === '@' && source[i + 1] === '"';
      if (objc || source[i] === '"' || source[i] === "'") {
        // C++ digit separators are not character literals.
        if (source[i] === "'" && /[0-9a-fA-F]/.test(source[i - 1] || '') && /[0-9a-fA-F]/.test(source[i + 1] || '')) { i++; continue; }
        const start=i,at=i+(objc?1:0),quote=source[at],triple=quote==='"'&&source.startsWith('"""',at);i=quotedEnd(at,'');
        if (quote === '"' && !triple) literals.push({start, end:i, kind:objc ? 'objc' : 'cstring', raw:source.slice(start, i)});
        blank(start, i); continue;
      }
      i++;
    }
    let mask = chars.join('');
    for (const m of mask.matchAll(/^[ \t]*#(?:[^\n]*\\\r?\n)*[^\n]*(?:\n|$)/gm)) { preprocessors.push({start:m.index,end:m.index+m[0].length}); blank(m.index,m.index+m[0].length); }
    mask = chars.join('');
    for (const m of mask.matchAll(/__attribute__\s*\(/g)) {
      let depth = 0, end = m.index+m[0].length-1;
      for (;end<mask.length;end++) { if(mask[end]==='(')depth++; else if(mask[end]===')'&&--depth===0){end++;break;} }
      if(depth)throw new Error('__attribute__ 括号未闭合。'); attributes.push({start:m.index,end,ctor:/\bconstructor\b/.test(mask.slice(m.index,end))});blank(m.index,end);
    }
    mask=chars.join(''); const pairs=new Map(), parentheses=new Map(),depthAt=new Uint32Array(mask.length+1), stack=[],ps=[];
    for(let p=0;p<mask.length;p++){depthAt[p]=stack.length;if(mask[p]==='{')stack.push(p);else if(mask[p]==='}'){if(!stack.length)throw new Error('源码含多余右大括号。');pairs.set(stack.pop(),p);}else if(mask[p]==='(')ps.push(p);else if(mask[p]===')'){if(!ps.length)throw new Error('源码含多余右括号。');parentheses.set(ps.pop(),p);}}
    if(stack.length||ps.length)throw new Error('源码括号未闭合。');
    return {mask,literals,preprocessors,attributes,pairs,parentheses,depthAt};
  }
  const scalarC=/^(?:BOOL|bool|_Bool|char|short|int|long|long long|unsigned|signed|float|double|long double|CGFloat|NSInteger|NSUInteger|NSTimeInterval|size_t|ssize_t|uintptr_t|intptr_t|ptrdiff_t|off_t|pid_t|kern_return_t|mach_vm_address_t|vm_address_t|u?int(?:8|16|32|64)(?:_t)?|(?:unsigned|signed) (?:char|short|int|long|long long)(?: int)?)$/;
  const swiftInteger=/^(?:Swift\.)?(?:U?Int(?:8|16|32|64)?)$/;
  function escapePattern(value){return value.replace(/[.*+?^$()|[\]\\]/g,'\\$&');}
  function stripStorage(type){return String(type).replace(/\b(?:static|inline|extern|register|virtual|friend|__inline__|__inline|_Nullable|_Nonnull|__nullable|__nonnull|__kindof)\b/g,' ').replace(/\s+/g,' ').trim();}
  function splitTop(text,separator){
    const result=[];let start=0,angle=0,paren=0,bracket=0,brace=0;
    for(let i=0;i<text.length;i++){
      const c=text[i];if(c==='(')paren++;else if(c===')')paren--;else if(c==='[')bracket++;else if(c===']')bracket--;else if(c==='{')brace++;else if(c==='}')brace--;
      else if(c==='<'&&text[i+1]!=='=')angle++;else if(c==='>'&&text[i-1]!=='-'&&angle)angle--;
      if(c===separator&&!angle&&!paren&&!bracket&&!brace){result.push(text.slice(start,i));start=i+1;}
    }
    result.push(text.slice(start));return result;
  }
  function aggregateCxx(type,source,seen){
    const name=type.replace(/^(?:struct|class|union)\s+/,'').split('::').pop(),escaped=escapePattern(name);
    if([...source.matchAll(new RegExp('\\b(?:class|struct|union)\\s+'+escaped+'\\b[^;{]*\\{','g'))].length>1)return null;
    if(new RegExp('\\benum(?:\\s+class|\\s+struct)?\\s+'+escaped+'\\b[^;{]*\\{').test(source))return 'return {};';
    const lex=scan(source),found=new RegExp('\\b(?:struct|union)\\s+'+escaped+'\\b\\s*\\{').exec(source);let brace=found?source.indexOf('{',found.index):null;
    if(brace===null){
      const candidates=[];
      for(const alias of source.matchAll(/\btypedef\s+(?:struct|union)(?:\s+[A-Za-z_]\w*)?\s*\{/g)){
        const open=alias.index+alias[0].length-1,close=lex.pairs.get(open);if(close===undefined)continue;
        if(new RegExp('^\\s*'+escaped+'\\s*;').test(source.slice(close+1)))candidates.push(open);
      }
      if(candidates.length!==1)return null;brace=candidates[0];
    }
    const end=lex.pairs.get(brace);if(end===undefined)return null;
    const body=source.slice(brace+1,end);
    // Prove common aggregates; never guess reference members or user constructors.
    if(/[(){}=&~]|\b(?:private|protected|virtual|friend|using|typedef|static)\b/.test(body))return null;
    for(const field of body.split(';').map(value=>value.trim()).filter(Boolean)){
      const declaration=/^([\s\S]+?)\s+[A-Za-z_]\w*(?:\s*\[[^\]]+\])*(?:\s*,\s*[A-Za-z_]\w*(?:\s*\[[^\]]+\])*)*$/.exec(field);if(!declaration)return null;
      const ft=declaration[1].replace(/\b(?:const|volatile)\b/g,' ').trim();
      if(!scalarC.test(ft)&&!/\*$/.test(ft)&&!cReturn(ft,source,true,new Set(seen)))return null;
    }
    return 'return {};';
  }
  function cReturn(type,source,cpp,seen){
    let t=stripStorage(type).replace(/\b(?:const|volatile)\b/g,' ').replace(/\s+/g,' ').trim();
    if(t==='void'||t==='IBAction')return 'return;';
    if(/[&]|\b(?:auto|decltype|constexpr|consteval|_Noreturn)\b/.test(t))return null;
    if(/\*$/.test(t))return 'return 0;';
    if(/^(?:id(?:\s*<[^>]+>)?|instancetype|Class|SEL)$/.test(t))return 'return nil;';
    if(scalarC.test(t))return 'return 0;';
    seen=seen||new Set();if(seen.has(t))return null;seen.add(t);const escaped=escapePattern(t),input=source||'';
    const alias=new RegExp('\\btypedef\\s+([^;{}]+?)\\s+'+escaped+'\\s*;').exec(input);if(alias)return cReturn(alias[1],input,cpp,seen);
    const usingAlias=new RegExp('\\busing\\s+'+escaped+'\\s*=\\s*([^;]+);').exec(input);if(usingAlias)return cReturn(usingAlias[1],input,cpp,seen);
    if(cpp){if(/^std::(?:optional|shared_ptr)<[\s\S]+>$/.test(t)||/^std::(?:string|wstring|u16string|u32string)$/.test(t))return 'return {};';return aggregateCxx(t,input,seen);}
    if(/^(?:struct|union)\s+[A-Za-z_]\w*$/.test(t))return 'return ('+t+'){0};';
    if(new RegExp('\\btypedef\\s+(?:struct|union)\\b[^;]*\\{[^}]*\\}\\s*'+escaped+'\\s*;').test(input))return 'return ('+t+'){0};';
    if(/^enum\s+[A-Za-z_]\w*$/.test(t)||new RegExp('\\btypedef\\s+enum\\b[^;]*\\{[^}]*\\}\\s*'+escaped+'\\s*;').test(input))return 'return ('+t+')0;';
    return null;
  }
  function swiftReturn(type){
    const t=String(type||'Void').replace(/\s+/g,'');
    if(t==='Void'||t==='()')return 'return';if(t==='Bool')return 'return false';
    if(/^(?:(?:Swift\.)?U?Int(?:8|16|32|64)?|Float|Double|CGFloat|TimeInterval)$/.test(t))return 'return 0';
    if(t==='String')return 'return ""';if(t.endsWith('?'))return 'return nil';
    if(/^\[[^:]+\]$/.test(t))return 'return []';if(/^\[.+:.+\]$/.test(t))return 'return [:]';
    if(t.startsWith('(')&&t.endsWith(')')){const types=splitTop(t.slice(1,-1),',');if(types.length<2)return null;const values=types.map(part=>swiftReturn(part.replace(/^[A-Za-z_]\w*:/,'')));if(values.every(value=>value&&value!=='return'))return 'return ('+values.map(value=>value.slice(7)).join(', ')+')';}
    return null;
  }
  function declarationStart(mask,at,depth){for(let p=at-1;p>=0;p--)if(((mask[p]===';'||mask[p]==='{')&&depth[p]<=depth[at])||(mask[p]==='}'&&depth[p]===depth[at]+1))return p+1;return 0;}
  function scopeInfo(mask,lex){
    const scopes=[];for(const [brace,end]of lex.pairs){const start=declarationStart(mask,brace,lex.depthAt),head=mask.slice(start,brace).trim();let m=/\bnamespace(?:\s+([A-Za-z_]\w*(?:::[A-Za-z_]\w*)*))?\s*$/.exec(head);
      if(m)scopes.push({brace,end,kind:'namespace',name:m[1]||''});
      else {const classes=[...head.matchAll(/\b(class|struct|union)\s+([A-Za-z_]\w*)/g)];m=classes.pop();if(m&&!/[()]/.test(head.slice(m.index+m[0].length)))scopes.push({brace,end,kind:'class',name:m[2]});else if(/\bextern\s*$/.test(head))scopes.push({brace,end,kind:'linkage',name:''});}

    }return scopes;
  }
  function removeTemplatePrefix(prefix){
    prefix=prefix.replace(/@end\b|@(?:implementation|interface)[^\n]*/g,' ');let p=0,hadTemplate=false;
    while(true){const m=/^\s*template\s*</.exec(prefix.slice(p));if(!m)break;hadTemplate=true;p+=m[0].length;let depth=1;while(p<prefix.length&&depth){if(prefix[p]==='<')depth++;else if(prefix[p]==='>'&&prefix[p-1]!=='-')depth--;p++;}if(depth)return {type:'',template:true};}
    return {type:prefix.slice(p).replace(/\[\[[\s\S]*?\]\]/g,' ').replace(/^\s*(?:public|private|protected)\s*:\s*/,'').trim(),template:hadTemplate};
  }
  function swiftImplicit(mask,lex,brace,end){
    const body=mask.slice(brace+1,end),depth=lex.depthAt[brace]+1;
    for(const m of body.matchAll(/\b(?:return|let|var|guard|while|for|defer|do|throw|func|class|struct|enum)\b|;/g))if(lex.depthAt[brace+1+m.index]===depth)return false;
    if(/^(?:if|switch)\b/.test(body.trim())&&/\breturn\b/.test(body))return false;return true;
  }
  function functions(source,lang,scanned){
    const lex=scanned||scan(source),items=[],mask=lex.mask;
    if(lang==='swift'){
      const re=/\bfunc\s+(\x60[^\x60\n]+\x60|[\p{L}_][\p{L}\p{N}_]*)\s*/gu;
      for(const m of mask.matchAll(re)){
        let paren=m.index+m[0].length;
        if(mask[paren]==='<'){let d=1;paren++;while(paren<mask.length&&d){if(mask[paren]==='<')d++;else if(mask[paren]==='>'&&mask[paren-1]!=='-')d--;paren++;}while(/\s/.test(mask[paren]||'')&&paren<mask.length)paren++;}
        if(mask[paren]!=='(')continue;const close=lex.parentheses.get(paren);if(close===undefined)continue;let brace=close+1;
        while(brace<mask.length&&!/[{};]/.test(mask[brace])){if(mask[brace]==='('&&lex.parentheses.has(brace))brace=lex.parentheses.get(brace);brace++;}
        if(mask[brace]!=='{')continue;const tail=mask.slice(close+1,brace),end=lex.pairs.get(brace);if(end===undefined||/\b(?:func|var|let|init|subscript)\b/.test(tail))continue;
        const arrow=/->\s*([\s\S]*?)(?:\bwhere\b|$)/.exec(tail),type=arrow?arrow[1].trim():'Void';
        let prefixStart=source.lastIndexOf('\n',m.index)+1;while(prefixStart>0){const previous=source.lastIndexOf('\n',prefixStart-2)+1,line=source.slice(previous,prefixStart).trim();if(!line.startsWith('@'))break;prefixStart=previous;}
        const before=source.slice(prefixStart,m.index),throwing=/\bthrows\b(?!\s*\()/.test(tail)&&!/\brethrows\b/.test(tail);
        let ret=throwing?'throw __ROOT_LICENSE_AUTHORIZATION_ERROR__':swiftReturn(type),diagnostic='';
        if(/@\w*Builder\b/.test(before)){ret=null;diagnostic='结果构造器函数保持原文，不能注入普通语句守卫。';}
        if(/\bNever\b/.test(type)){ret=null;diagnostic='Never 返回契约没有可安全拒绝的返回值。';}
        if(!ret&&!diagnostic)diagnostic=/\b(?:rethrows|throws\s*\()/.test(tail)?'此函数限制了可抛错误，且返回类型没有通用拒绝值。':'返回类型没有可证明安全的拒绝值；可抛错误的函数可使用授权错误。';
        items.push({key:'swift:'+m[1]+':'+brace,kind:'swift',name:m[1],label:m[1]+'('+source.slice(paren+1,close).replace(/\s+/g,' ').trim()+')',start:m.index,brace,end,ret,runnable:false,returnType:type,throwing,implicitReturn:type!=='Void'&&type!=='()'&&swiftImplicit(mask,lex,brace,end),diagnostic});
      }
    }else{
      const scopes=scopeInfo(mask,lex),classNames=new Set(scopes.filter(scope=>scope.kind==='class').map(scope=>scope.name)),ignored=new Set(['if','for','while','switch','catch','sizeof','alignof','decltype','noexcept','requires','static_assert','return','throw','__attribute__','__declspec']);
      for(const [paren,close]of lex.parentheses){
        if([...lex.parentheses].some(([open,end])=>open<paren&&end>close))continue;
        const nameMatch=/((?:[A-Za-z_]\w*::)*~?[A-Za-z_]\w*)\s*$/.exec(mask.slice(0,paren));if(!nameMatch)continue;
        const qualified=nameMatch[1],name=qualified.split('::').pop();if(ignored.has(name))continue;
        const nameAt=paren-nameMatch[0].length;
        // Objective-C category headers use the same `Name (Category)` shape as a C/C++
        // function declarator.  Do not let the generic scanner consume the following
        // method body and expose `Name(Category)` as a selectable business function.
        if(lang==='objcpp'){
          const lineStart=mask.lastIndexOf('\n',nameAt-1)+1;
          if(/^\s*@(implementation|interface|protocol)\b/.test(mask.slice(lineStart,paren)))continue;
        }
        let brace=close+1;
        while(brace<mask.length&&!/[{};=]/.test(mask[brace])){if(mask[brace]==='('&&lex.parentheses.has(brace))brace=lex.parentheses.get(brace);brace++;}
        if(mask[brace]!=='{')continue;const end=lex.pairs.get(brace);if(end===undefined)continue;
        const enclosing=scopes.filter(scope=>scope.brace<brace&&scope.end>end).sort((a,b)=>a.brace-b.brace),enclosingClass=enclosing.filter(scope=>scope.kind==='class').pop();
        let start=declarationStart(mask,nameAt,lex.depthAt);const metadata=[...mask.slice(start,nameAt).matchAll(/@end\b|@(?:implementation|interface)[^\n]*/g)].pop();if(metadata)start+=metadata.index+metadata[0].length;while(start<nameAt&&/\s/.test(mask[start]))start++;const stripped=removeTemplatePrefix(mask.slice(start,nameAt)),tail=mask.slice(close+1,brace);
        if(/[=]|\b(?:return|new|delete|co_await)\b/.test(stripped.type)||/^\s*[.:?]/.test(stripped.type))continue;
        const trailing=/->\s*([\s\S]*?)(?:\brequires\b|$)/.exec(tail),type=trailing?trailing[1].trim():stripped.type;
        const member=Boolean(enclosingClass)||qualified.split('::').slice(0,-1).some(part=>classNames.has(part));
        const special=name.startsWith('~')||!type||/\b(?:explicit|operator)\b/.test(type)||(enclosingClass&&name===enclosingClass.name);
        const templated=stripped.template||enclosing.some(scope=>/\btemplate\s*</.test(mask.slice(declarationStart(mask,scope.brace,lex.depthAt),scope.brace)));
        const functionTry=/\btry\b/.test(tail),constexpr=/\b(?:constexpr|consteval|noreturn|_Noreturn|naked|interrupt)\b/.test(type+' '+tail);
        const ret=special||functionTry||constexpr?null:cReturn(type,mask,lang==='cpp'||lang==='objcpp');
        if(items.some(item=>item.brace<paren&&item.end>end)&&!member)continue;
        const valueInitPolicy=!ret&&!special&&!functionTry&&!constexpr&&(lang==='cpp'||lang==='objcpp')&&!/[&]|\b(?:auto|decltype|void)\b/.test(type)&&!referenceLike(type,mask);
        const params=source.slice(paren+1,close),addressable=!member&&!templated&&!functionTry;
        const paramTypes=splitTop(mask.slice(paren+1,close),',').map(part=>splitTop(part,'=')[0].trim()).join(', ');
        let diagnostic=special?'构造、析构与转换函数保持原文，避免破坏对象生命周期。':constexpr?'常量求值或特殊调用约定不能插入运行时守卫。':functionTry?'函数 try-block 需编译器级改写，保持原文。':!ret?'返回值没有已证明安全的拒绝值；引用不能返回临时对象。':'';
        if(ret&&!addressable)diagnostic='加入授权守卫；成员函数和未实例化模板不伪造函数地址，代码完整性由 SDK 守卫及已批准发布包辅助校验。';
        items.push({key:'c:'+qualified+':'+brace,kind:'function',name:qualified,label:qualified+'('+params.replace(/\s+/g,' ').trim()+')',start,nameAt,brace,end,ret,runnable:false,returnType:type,member,templated,addressable,paramTypes,valueInitPolicy,diagnostic});
      }
    }
    if(lang==='objcpp'){
      const implementations=[...mask.matchAll(/@implementation\s+([A-Za-z_]\w*)[^\n]*/g)].map(m=>({cls:m[1],start:m.index,end:mask.indexOf('@end',m.index+m[0].length)}));
      for(const m of mask.matchAll(/^[ \t]*([-+])[ \t]*\(([^)]*)\)[ \t]*([^{;]*?)\s*\{/gm)){
        const brace=m.index+m[0].length-1,end=lex.pairs.get(brace),owner=implementations.find(impl=>impl.start<m.index&&impl.end>brace);
        if(!owner||end===undefined||lex.depthAt[brace]!==0)continue;
        const parts=[...m[3].matchAll(/([\p{L}_][\p{L}\p{N}_]*)\s*:/gu)],selector=parts.length?parts.map(part=>part[1]+':').join(''):m[3].trim().split(/\s+/)[0];
        if(!/^[\p{L}_][\p{L}\p{N}_:]*$/u.test(selector))continue;
        const lifecycle=/^(?:init(?:With[A-Z][\w:]*)?|dealloc|loadView|viewDidLoad|viewWillAppear:|viewDidAppear:|viewWillDisappear:|viewDidDisappear:|viewDidLayoutSubviews|viewWillLayoutSubviews|didReceiveMemoryWarning|application:[\w:]+|scene:[\w:]+|URLSession:[\w:]+|observeValueForKeyPath:[\w:]+)$/.test(selector),load=m[1]==='+'&&selector==='load';
        const ret=lifecycle||load?null:cReturn(m[2],mask,true);
        items.push({key:'m:'+m[1]+owner.cls+':'+selector+':'+brace,kind:'method',cls:owner.cls,selector,name:selector,classMethod:m[1]==='+',load,label:m[1]+'['+owner.cls+' '+selector+']',start:m.index,brace,end,ret,returnType:m[2],runnable:false,addressable:false,member:true,templated:false,valueInitPolicy:false,diagnostic:lifecycle||load?'系统生命周期与初始化回调保持原文。':'ObjC++ 方法保留原调用，普通入口登记真实 IMP，直接调用入口登记编译器实际代码地址。'});
      }
    }
    return items.sort((a,b)=>a.brace-b.brace);
  }
  function integerToken(raw){
    const text=String(raw),match=/^(?:0[xX]([0-9a-fA-F](?:[0-9a-fA-F'_]*[0-9a-fA-F])?)|((?:0|[1-9](?:[0-9'_]*[0-9])?)))([uU](?:[lL]{1,2})?|[lL]{1,2}[uU]?)?$/.exec(text);
    if(!match)throw new Error('云端数值必须是完整的十六进制或十进制整数字面量，原文件保持不变。');
    const radix=match[1]?16:10,digits=(match[1]||match[2]).replace(/['_]/g,''),number=BigInt((radix===16?'0x':'')+digits),suffix=(match[3]||'').toLowerCase();
    if(number>0xffffffffffffffffn)throw new Error('云端整数超出 64 位范围，原文件保持不变。');
    return{number,suffix,radix};
  }
  function numericCandidates(source,lang,scanned,discovered){
    if(lang!=='swift')return [];const lex=scanned||scan(source),items=discovered||functions(source,lang,lex),result=[];
    const pattern=/\b(?:0[xX][0-9a-fA-F](?:[0-9a-fA-F_]*[0-9a-fA-F])?|(?:0|[1-9](?:[0-9_]*[0-9])?))\b/g;
    for(const m of lex.mask.matchAll(pattern)){
      const start=m.index,end=start+m[0].length,kind=/^0[xX]/.test(m[0])?'hex':'decimal';
      if(kind==='hex'&&/[.pP]/.test(lex.mask[end]||''))continue;
      if(kind==='decimal'&&(/[.eE]/.test(lex.mask[end]||'')||lex.mask[start-1]==='.'))continue;
      const owner=items.filter(item=>item.brace<start&&item.end>end&&item.ret).sort((a,b)=>b.brace-a.brace)[0];if(!owner)continue;
      const cut=Math.max(lex.mask.lastIndexOf('\n',start),lex.mask.lastIndexOf(';',start),owner.brace),prefix=lex.mask.slice(cut+1,start),after=lex.mask.slice(end,end+120);let type=null,inferred=false,bitPattern=false;
      const declaration=/\b(?:let|var)\s+(?:\x60[^\x60\n]+\x60|[\p{L}_][\p{L}\p{N}_]*)\s*:\s*((?:Swift\.)?U?Int(?:8|16|32|64)?)\s*=\s*[-+]?\s*$/u.exec(prefix),conversion=/\b((?:Swift\.)?U?Int(?:8|16|32|64)?)\s*\(\s*[-+]?\s*$/.exec(prefix);
      const inferredDeclaration=/\b(?:let|var)\s+(?:\x60([^\x60\n]+)\x60|([\p{L}_][\p{L}\p{N}_]*))\s*=\s*[-+]?\s*$/u.exec(prefix);
      bitPattern=/\bUnsafe(?:Mutable)?(?:RawPointer|Pointer\s*<[^>\n]+>)\s*\(\s*bitPattern\s*:\s*[-+]?\s*$/u.test(prefix);
      if(declaration)type=declaration[1];
      else if(conversion)type=conversion[1];
      else if(swiftInteger.test(owner.returnType.replace(/\s+/g,''))&&/^\s*(?:return\s+)?[-+]?\s*$/.test(prefix)&&/^\s*(?:[;\n}]|$)/.test(after))type=owner.returnType.replace(/\s+/g,'');
      else if(bitPattern){const amount=integerToken(source.slice(start,end)).number;type=amount<=0x7fffffffffffffffn?'Int':'UInt';}
      else if(inferredDeclaration){const name=inferredDeclaration[1]||inferredDeclaration[2]||'';if(/offset|address|addr|rva|slide|(?:^|_)(?:base|ptr|pointer)(?:_|$)|偏移|地址|基址/i.test(name)){type='Int';inferred=true;}}
      if(!type||lex.preprocessors.some(p=>p.start<=start&&p.end>start)||/@|\b(?:case|enum)\b/.test(prefix))continue;
      const negative=/-\s*$/.test(prefix),signed=/^(?:Swift\.)?Int(8|16|32|64)?$/.exec(type),amount=integerToken(source.slice(start,end)).number;
      if(negative&&signed&&amount>(1n<<(BigInt(signed[1]||64)-1n)))continue;
      const inNestedType=[...lex.pairs].some(([open,close])=>open>owner.brace&&close<owner.end&&open<start&&close>end&&/\b(?:class|struct|enum|extension)\s+[\p{L}_][\p{L}\p{N}_]*[^{};]*$/u.test(lex.mask.slice(Math.max(owner.brace+1,open-240),open)));
      if(inNestedType)continue;
      const minus=negative?start-(prefix.length-prefix.lastIndexOf('-')):start;
      result.push({id:kind+':'+start+':'+end,start,end,replaceStart:negative?minus:start,raw:source.slice(start,end),kind,owner,line:source.slice(0,start).split('\n').length,swiftType:type,swiftNegative:!!(negative&&signed),inferredType:inferred});
    }return result;
  }
  function applyEdits(source,edits){
    let out=source,previous=source.length+1;for(const edit of edits.slice().sort((a,b)=>b.start-a.start||b.end-a.end)){if(edit.start<0||edit.end<edit.start||edit.end>previous)throw new Error('改写范围重叠，原文件保持不变。');out=out.slice(0,edit.start)+edit.text+out.slice(edit.end);previous=edit.start;}return out;
  }
  const cIntegerTypePattern='(?:std\\s*::\\s*)?(?:u?int(?:8|16|32|64)_t|uintptr_t|intptr_t|size_t|ssize_t|ptrdiff_t|NSInteger|NSUInteger|mach_vm_address_t|vm_address_t|off_t|unsigned\\s+long\\s+long(?:\\s+int)?|signed\\s+long\\s+long(?:\\s+int)?|long\\s+long(?:\\s+int)?|unsigned\\s+long(?:\\s+int)?|signed\\s+long(?:\\s+int)?|long(?:\\s+int)?|unsigned\\s+int|signed\\s+int|unsigned\\s+short(?:\\s+int)?|signed\\s+short(?:\\s+int)?|short(?:\\s+int)?|unsigned\\s+char|signed\\s+char|int)';
  function normalizedCIntegerType(type){
    let text=String(type||'').replace(/\b(?:const|volatile|static|register|_Atomic)\b/g,'').replace(/std\s*::\s*/g,'').replace(/\s+/g,' ').trim().replace(/\s+int$/,'');
    if(text==='signed')text='int';if(text==='unsigned')text='unsigned int';if(text==='signed long')text='long';if(text==='signed long long')text='long long';if(text==='signed short')text='short';
    return text;
  }
  function contextualIntegerType(type,negative,bitPattern){
    const name=normalizedCIntegerType(type),signed={
      'signed char':['SCHAR_MAX','UCHAR_MAX','signed char'],'int8_t':['INT8_MAX','UINT8_MAX','int8_t'],short:['SHRT_MAX','USHRT_MAX','short'],int16_t:['INT16_MAX','UINT16_MAX','int16_t'],int:['INT_MAX','UINT_MAX','int'],int32_t:['INT32_MAX','UINT32_MAX','int32_t'],long:['LONG_MAX','ULONG_MAX','long'],'long long':['LLONG_MAX','ULLONG_MAX','long long'],int64_t:['INT64_MAX','UINT64_MAX','int64_t'],intptr_t:['INTPTR_MAX','UINTPTR_MAX','intptr_t'],ssize_t:['INTPTR_MAX','UINTPTR_MAX','ssize_t'],ptrdiff_t:['PTRDIFF_MAX','UINTPTR_MAX','ptrdiff_t'],NSInteger:['INTPTR_MAX','UINTPTR_MAX','NSInteger'],off_t:['INT64_MAX','UINT64_MAX','off_t']
    },unsigned={
      'unsigned char':['UCHAR_MAX','unsigned char'],uint8_t:['UINT8_MAX','uint8_t'],'unsigned short':['USHRT_MAX','unsigned short'],uint16_t:['UINT16_MAX','uint16_t'],'unsigned int':['UINT_MAX','unsigned int'],uint32_t:['UINT32_MAX','uint32_t'],'unsigned long':['ULONG_MAX','unsigned long'],'unsigned long long':['ULLONG_MAX','unsigned long long'],uint64_t:['UINT64_MAX','uint64_t'],uintptr_t:['UINTPTR_MAX','uintptr_t'],size_t:['SIZE_MAX','size_t'],NSUInteger:['UINTPTR_MAX','NSUInteger'],mach_vm_address_t:['UINT64_MAX','mach_vm_address_t'],vm_address_t:['UINTPTR_MAX','vm_address_t']
    };
    if(signed[name]){const [limit,unsignedLimit,cast]=signed[name],maximum=bitPattern?'((uint64_t)'+unsignedLimit+')':'((uint64_t)'+limit+(negative?' + UINT64_C(1))':')');return{type:cast,maximum,signed:true,negative:!!negative,bitPattern:!!bitPattern,effectiveType:name};}
    if(unsigned[name]){const [limit,cast]=unsigned[name];return{type:cast,maximum:'((uint64_t)'+limit+')',signed:false,negative:!!negative,effectiveType:name};}
    return null;
  }
  function cIntegerLiteral(raw,effectiveType,negative){
    const token=integerToken(raw),number=token.number,suffix=token.suffix;
    if(effectiveType){const contextual=contextualIntegerType(effectiveType,negative);if(contextual)return{...contextual,number};}
    const decimal=token.radix===10;let type;
    if(suffix.includes('ll'))type=suffix.includes('u')||number>0x7fffffffffffffffn?'unsigned long long':'long long';
    else if(suffix.includes('l'))type=suffix.includes('u')||number>0x7fffffffffffffffn?'unsigned long':'long';
    else if(suffix.includes('u'))type=number<=0xffffffffn?'unsigned int':'unsigned long';
    else if(decimal)type=number<=0x7fffffffn?'int':number<=0x7fffffffffffffffn?'long':'unsigned long long';
    else type=number<=0x7fffffffn?'int':number<=0xffffffffn?'unsigned int':number<=0x7fffffffffffffffn?'long':'unsigned long';
    const fallback=contextualIntegerType(type,negative);return{...fallback,number};
  }
  function cIntegerContext(source,literal,lang){
    integerToken(literal.raw);
    if(literal&&literal.effectiveType){const known=contextualIntegerType(literal.effectiveType,!!literal.unaryNegative,!!literal.integerBitPattern);if(known)return{...known,replaceStart:literal.replaceStart??literal.start};}
    const start=literal.start,owner=literal.owner||{},cut=Math.max(source.lastIndexOf(';',start),source.lastIndexOf('{',start),owner.brace??-1),prefix=source.slice(cut+1,start),mask=prefix.replace(/\/\*[\s\S]*?\*\//g,' ').replace(/\/\/[^\n]*/g,' ');
    const unary=/((?:^|[=(:,?{;]|\breturn)\s*)-\s*$/.exec(mask),negative=!!unary,replaceStart=negative?cut+1+mask.lastIndexOf('-'):start;
    const cast=new RegExp('\\(\\s*('+cIntegerTypePattern+'|(?:const\\s+)?(?:void|[A-Za-z_]\\w*(?:::\\w+)?)(?:\\s+const)?\\s*\\*+)\\s*\\)\\s*[-+]?\\s*$').exec(mask);
    const cppCast=new RegExp('\\b(?:static_cast|reinterpret_cast)\\s*<\\s*('+cIntegerTypePattern+'|[^<>]+\\*+)\\s*>\\s*\\(\\s*[-+]?\\s*$').exec(mask);
    const declaration=new RegExp('\\b('+cIntegerTypePattern+')\\s+(?:[*&]\\s*)?[A-Za-z_]\\w*\\s*=\\s*(?:\\([^)]*\\)\\s*)?[-+]?\\s*$').exec(mask);
    let type=cast?.[1]||cppCast?.[1]||declaration?.[1]||'';
    if(/\*/.test(type))type='uintptr_t';
    if(!type&&/\breturn\s*[-+]?\s*$/.test(mask))type=owner.returnType||'';
    if(!type&&/[+-]\s*$/.test(mask)&&/\b(?:[A-Za-z_]\w*(?:base|addr|address|ptr|pointer|rva|slide)[A-Za-z_0-9]*|(?:base|addr|address|ptr|pointer|rva|slide)[A-Za-z_0-9]*)\b|基址|指针|地址/i.test(mask))type='uintptr_t';
    if(!type&&/\b(?:read(?:pointer|ptr|address|addr|memory)\w*|get(?:realoffset|address|addr|pointer|ptr|base)\w*)\s*\([^,;{}]*$/i.test(mask))type='uintptr_t';
    const result=contextualIntegerType(type,negative,!!(cast||cppCast))||cIntegerLiteral(literal.raw,null,negative);return{...result,replaceStart};
  }
  global.RootIntegrationAnalyzer = Object.freeze({ extension, language, filename, scan, cReturn, functions, integerToken, numericCandidates, cIntegerLiteral, cIntegerContext });
})(window);

