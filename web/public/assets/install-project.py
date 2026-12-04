#!/usr/bin/env python3
"""Idempotent Xcode integration. Run beside the extracted integration bundle."""
import xml.etree.ElementTree as ET
import argparse, datetime, hashlib, json, os, pathlib, plistlib, re, shutil, subprocess, sys, shlex, tempfile

def fail(message):
    raise SystemExit(message)

def main():
    ap=argparse.ArgumentParser(description='自动备份并接入 Xcode 工程；先运行 --dry-run 查看计划。')
    ap.add_argument('project', help='.xcodeproj 路径')
    ap.add_argument('--target', help='有多个 App/扩展目标时指定目标名称')
    ap.add_argument('--dry-run',action='store_true')
    ap.add_argument('--verify-build',action='store_true',help='接入后使用原目标编译校验；失败恢复本次接入前文件，不要求手改源码')
    ap.add_argument('--configuration',default='Release',help='编译校验配置（默认 Release）')
    ap.add_argument('--restrict-configuration',action='append',default=[],help='加入 __RESTRICT 的 App 归档配置名；可重复，默认 Release')
    ap.add_argument('--sdk',default='iphoneos',help='编译校验 SDK（默认 iphoneos，测试可用 iphonesimulator）')
    ap.add_argument('--undo',help='恢复本脚本指定备份目录')
    args=ap.parse_args()
    restrict_configurations=set(args.restrict_configuration or ['Release'])
    if any(not isinstance(name,str) or not name or len(name.encode('utf-8'))>128 or name.strip()!=name or any(ord(character)<32 or ord(character)==127 for character in name) for name in restrict_configurations):fail('__RESTRICT 配置名无效。')
    project=pathlib.Path(args.project).expanduser().resolve()
    if project.suffix!='.xcodeproj' or not (project/'project.pbxproj').is_file():fail('请指定有效的 .xcodeproj。')
    root=project.parent; pbx=project/'project.pbxproj'; bundle=pathlib.Path(__file__).resolve().parent
    def contained(path):
        path=path.resolve()
        try:path.relative_to(root)
        except ValueError:fail('工程引用超出工程目录，已停止：'+str(path))
        return path
    if args.undo:
        backup=pathlib.Path(args.undo).resolve()
        meta=json.loads((backup/'restore.json').read_text(encoding='utf-8'))
        if meta['root']!=str(root):fail('备份不属于此工程。')
        if not isinstance(meta.get('files'),list):fail('备份清单格式无效。')
        restore=[]; seen=set()
        for item in meta['files']:
            name=item.get('path') if isinstance(item,dict) else None
            if not isinstance(name,str) or pathlib.PurePath(name).is_absolute() or name in seen or not isinstance(item.get('existed'),bool):fail('备份清单路径无效。')
            seen.add(name);dest=contained(root/name);source=backup/'files'/name
            if item['existed'] and not source.is_file():fail('备份文件缺失，尚未恢复任何文件：'+name)
            if item['existed'] and item.get('sha256') and hashlib.sha256(source.read_bytes()).hexdigest()!=item['sha256']:fail('备份文件校验不匹配，尚未恢复任何文件：'+name)
            restore.append((item,dest))
        for item,dest in restore:
            if args.dry_run:print('恢复',dest);continue
            if item['existed']:
                dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(backup/'files'/item['path'],dest)
            elif dest.is_file():dest.unlink()
        print('恢复计划完成。' if args.dry_run else '已恢复本次接入前的文件。');return
    manifest_path=bundle/'接入清单.json'
    if manifest_path.is_file():manifest=json.loads(manifest_path.read_text(encoding='utf-8'))
    else:fail('缺少接入清单.json，请重新下载完整接入包。')
    if manifest.get('version') not in (2,3):fail('接入清单版本过旧或无效，请重新生成并下载完整接入包。')
    business=manifest.get('business_files',manifest.get('files',[])); generated=manifest.get('generated_files',[]); support=manifest.get('support_files')
    business_sha256=manifest.get('business_sha256');integration_id=manifest.get('integration_id');integrity_enabled=manifest.get('integrity_enabled')
    if not isinstance(business,list) or not isinstance(generated,list) or not isinstance(support,list) or not isinstance(business_sha256,dict) or type(integrity_enabled) is not bool:fail('接入清单格式错误。')
    if not business or any(not isinstance(name,str) for name in business+generated+support):fail('接入清单格式错误。')
    all_names=business+generated
    if len(all_names)!=len(set(all_names)):fail('接入文件名重复。')
    if set(business_sha256)!=set(business):fail('接入清单的业务源码哈希不完整。')
    for name,digest in business_sha256.items():
        if not isinstance(name,str) or not isinstance(digest,str) or not re.fullmatch(r'[0-9a-f]{64}',digest):fail('接入清单的业务源码哈希无效。')
    if not isinstance(integration_id,str) or not re.fullmatch(r'[0-9a-f]{16}',integration_id):fail('接入清单的接入标识无效。')
    if manifest['version']==3:
        context=manifest.get('context_headers');build=manifest.get('build_manifest');build_id=manifest.get('build_manifest_id');sdk_version=manifest.get('sdk_template_version')
        if not isinstance(context,list) or len(context)!=len(set(context)) or any(not isinstance(name,str) or name not in business or pathlib.PurePath(name).suffix.lower() not in ('.h','.hpp') for name in context):fail('接入清单的声明依赖无效。')
        if not isinstance(build,dict) or build.get('v')!=1 or build.get('integration_id')!=integration_id or build.get('sdk_template_version')!=sdk_version or build.get('manifest_id')!=build_id or not isinstance(build_id,str) or not re.fullmatch(r'[0-9a-f]{64}',build_id):fail('接入清单与中央构建身份不一致。')
    for name in all_names:
        if not isinstance(name,str) or pathlib.PurePath(name).name!=name or '\\' in name or name in ['.','..'] or not (bundle/'业务文件'/name).is_file():fail('接入文件路径无效。')
    sdk=bundle/'RootLicenseSDK'
    if not (sdk/'www.m').is_file() or not (sdk/'RootLicenseWire.m').is_file():fail('授权 SDK 不完整。')
    integrity_files={'RootLicenseIntegrity.h','RootLicenseIntegrity.m'}
    present_integrity={name for name in integrity_files if (sdk/name).is_file()}
    if present_integrity!=(integrity_files if integrity_enabled else set()):fail('接入清单与文件哈希校验模块不一致，请重新下载完整接入包。')
    build_options=sdk/'RootLicenseBuildOptions.h'
    if not build_options.is_file():fail('授权 SDK 缺少构建选项头文件。')
    try:build_options_text=build_options.read_text(encoding='utf-8')
    except (OSError,UnicodeDecodeError):fail('授权 SDK 构建选项头文件无效。')
    build_option=re.findall(r'^\s*#\s*define\s+ROOT_LICENSE_ENABLE_INTEGRITY\s+([01])\s*$',build_options_text,re.MULTILINE)
    if build_option!=['1' if integrity_enabled else '0']:fail('接入清单与 SDK 文件哈希构建选项不一致，请重新下载完整接入包。')
    expected_support={'RootLicenseProjectBridge.h','RootLicenseProjectBridge.m'}
    if any(pathlib.PurePath(name).suffix.lower()=='.swift' for name in business):expected_support.add('RootLicenseProjectBridge.swift')
    if len(support)!=len(set(support)) or set(support)!=expected_support:fail('接入清单的项目桥接文件无效。')
    if any(not (sdk/name).is_file() for name in support):fail('授权 SDK 缺少项目桥接文件，请重新下载完整接入包。')
    raw=subprocess.check_output(['/usr/bin/plutil','-convert','xml1','-o','-',str(pbx)])
    data=plistlib.loads(raw); objects=data['objects']; parent={}
    for uid,obj in objects.items():
        for child in obj.get('children',[]):parent[child]=uid
    def path_for(uid,seen=None):
        if uid not in objects:return None
        seen=set() if seen is None else seen
        if uid in seen:return None
        seen.add(uid); obj=objects[uid]; tree=obj.get('sourceTree','<group>'); part=obj.get('path','')
        if tree in ['SOURCE_ROOT','<absolute>']:return pathlib.Path(part) if os.path.isabs(part) else root/part
        if tree!='<group>':return None
        base=path_for(parent[uid],seen) if uid in parent else root
        return base/part if base is not None else None
    all_targets=[(uid,obj) for uid,obj in objects.items() if obj.get('isa')=='PBXNativeTarget']
    supported=['com.apple.product-type.application','com.apple.product-type.library.dynamic']
    if args.target:
        named=[t for t in all_targets if t[1].get('name')==args.target]
        if named and any(t[1].get('productType') not in supported for t in named):fail('此工具仅接入 iOS App 或动态库目标；不支持 App Extension 或 Framework，请选择 App/动态库目标。')
    targets=[t for t in all_targets if t[1].get('productType') in supported and (not args.target or t[1].get('name')==args.target)]
    if len(targets)!=1:fail('请使用 --target 指定唯一目标。可选目标：'+', '.join(o.get('name','') for _,o in all_targets if o.get('productType') in supported))
    target_id,target=targets[0]
    phases=[objects[x] for x in target.get('buildPhases',[]) if objects[x].get('isa')=='PBXSourcesBuildPhase']
    if len(phases)!=1:fail('目标源码构建阶段不明确，已停止。')
    sources=phases[0]; plans=[]; wanted=[]
    target_key=hashlib.sha256(target_id.encode('utf-8')).hexdigest()[:12]
    sdk_dir_name='RootLicenseSDK-'+target_key
    sdk_install=contained(root/sdk_dir_name)
    state_path=contained(sdk_install/'.integration-state.json')
    excluded={'Pods','Carthage','.git','.build','build','DerivedData','RootLicenseSDK','LicenseBusiness'}
    files=[]
    def integration_bundle_dir(path):
        return path.resolve()==bundle or ((path/'install-project.py').is_file() and (path/'接入清单.json').is_file() and (path/'业务文件').is_dir() and (path/'RootLicenseSDK').is_dir())
    for dirname,dirs,names in os.walk(str(root)):
        dirs[:]=[d for d in dirs if d not in excluded and not d.startswith('RootLicenseSDK-') and not d.startswith('.license-backup-') and not d.endswith('.xcodeproj') and not d.endswith('.xcassets') and not integration_bundle_dir(pathlib.Path(dirname)/d)]
        files.extend(pathlib.Path(dirname)/n for n in names)
    def normalized_source_sha256(path):
        try:text=path.read_bytes().decode('utf-8-sig')
        except (OSError,UnicodeDecodeError):return None
        text=text.replace('\r\n','\n').replace('\r','\n')
        return hashlib.sha256(text.encode('utf-8')).hexdigest()
    def target_contains_source(tid,obj,path):
        resolved=path.resolve()
        for phase_id in obj.get('buildPhases',[]):
            phase=objects.get(phase_id,{})
            if phase.get('isa')!='PBXSourcesBuildPhase':continue
            for build_id in phase.get('files',[]):
                ref=objects.get(build_id,{}).get('fileRef');found=path_for(ref) if ref else None
                if found is not None and found.resolve()==resolved:return True
        for group_id in obj.get('fileSystemSynchronizedGroups',[]):
            group=objects.get(group_id,{})
            if group.get('isa')!='PBXFileSystemSynchronizedRootGroup':continue
            base=path_for(group_id)
            if base is None:continue
            try:relative=resolved.relative_to(base.resolve()).as_posix()
            except ValueError:continue
            excluded_paths=set()
            for exception_id in group.get('exceptions',[]):
                exception=objects.get(exception_id,{})
                if exception.get('isa')=='PBXFileSystemSynchronizedBuildFileExceptionSet' and exception.get('target')==tid:
                    excluded_paths.update(item for item in exception.get('membershipExceptions',[]) if isinstance(item,str))
            if relative and relative not in excluded_paths:return True
        return False
    def source_memberships(path):
        return [(tid,obj.get('name','')) for tid,obj in all_targets if obj.get('productType') in supported and target_contains_source(tid,obj,path)]
    previous_state=None
    if state_path.is_file():
        try:previous_state=json.loads(state_path.read_text(encoding='utf-8'))
        except (OSError,ValueError):fail('当前目标的接入状态文件损坏，请使用上次备份恢复后重试。')
        if not isinstance(previous_state,dict) or previous_state.get('version')!=1 or previous_state.get('target_id')!=target_id or not isinstance(previous_state.get('business'),dict):
            fail('当前目标的接入状态文件无效，请使用上次备份恢复后重试。')
        if set(previous_state['business'])!=set(business):fail('本次业务文件集合与已安装接入状态不同，请先使用上次备份恢复原工程。')
    next_state={'version':1,'target_id':target_id,'target_name':target.get('name',''),'integration_id':integration_id,'integrity_enabled':integrity_enabled,'business':{}}
    context_headers=set(manifest.get('context_headers',[])) if manifest['version']==3 else set()
    for name in business:
        suffix=pathlib.PurePath(name).suffix.lower();expected=business_sha256[name];source=bundle/'业务文件'/name
        installed=normalized_source_sha256(source)
        if installed is None:fail('接入后的业务源码不是 UTF-8 文本：'+name)
        dest=None;entry=previous_state['business'].get(name) if previous_state else None
        if entry is not None:
            if not isinstance(entry,dict) or entry.get('original_sha256')!=expected or not re.fullmatch(r'[0-9a-f]{64}',str(entry.get('installed_sha256',''))):
                fail('本次业务源码与已安装接入状态不一致，请先使用上次备份恢复原工程：'+name)
            relative=entry.get('path')
            if not isinstance(relative,str) or pathlib.PurePath(relative).is_absolute() or pathlib.PurePath(relative).suffix.lower()!=suffix:
                fail('已安装接入状态的业务路径无效：'+name)
            dest=contained(root/relative)
            current=normalized_source_sha256(dest)
            if current not in [expected,entry['installed_sha256']]:fail('业务源码在上次接入后已被修改；为避免覆盖客户改动，已停止：'+str(dest.relative_to(root)))
            duplicates=[path for path in files if path.resolve()!=dest.resolve() and not path.is_symlink() and path.suffix.lower()==suffix and normalized_source_sha256(path)==expected]
            if duplicates:fail('工程中又出现了同源业务文件，无法安全更新：'+', '.join(str(path.relative_to(root)) for path in duplicates))
        else:
            matches=[]
            for path in files:
                if path.is_symlink() or path.suffix.lower()!=suffix:continue
                try:path.resolve().relative_to(bundle);continue
                except ValueError:pass
                if normalized_source_sha256(path)==expected:matches.append(path)
            if not matches:fail('未找到与 '+name+' 同后缀且接入前源码哈希一致的工程文件。请恢复未接入的原文件后重试；脚本不会盲目新增 '+name+'。')
            if len(matches)>1:fail('找到多个与 '+name+' 同后缀且源码哈希相同的文件，无法确定唯一替换目标：'+', '.join(str(path.relative_to(root)) for path in matches))
            dest=contained(matches[0])
        if name in context_headers:
            if installed!=expected or normalized_source_sha256(dest)!=expected:fail('只读声明依赖已改变，尚未修改工程：'+name)
            next_state['business'][name]={'path':dest.relative_to(root).as_posix(),'original_sha256':expected,'installed_sha256':expected}
            continue
        memberships=source_memberships(dest)
        if not any(tid==target_id for tid,_ in memberships):fail('业务源码不属于所选目标 '+str(target.get('name',''))+'：'+str(dest.relative_to(root)))
        if len(memberships)!=1:fail('业务源码同时属于多个目标，直接覆盖会破坏其他目标；请先拆分文件：'+str(dest.relative_to(root))+'（'+', '.join(name for _,name in memberships)+'）')
        plans.append((source,dest));wanted.append(dest)
        next_state['business'][name]={'path':dest.relative_to(root).as_posix(),'original_sha256':expected,'installed_sha256':installed}
    for name in generated:
        dest=contained(root/'LicenseBusiness'/name);plans.append((bundle/'业务文件'/name,dest));wanted.append(dest)
    sdk_sources=set()
    for src in sorted(sdk.iterdir()):
        if src.name=='MyFeature.m' or src.name.startswith('SDKExamples'):continue
        if src.is_file() and src.suffix in ['.h','.m','.mm','.c','.cc','.cpp','.cxx','.swift']:
            dest=contained(sdk_install/src.name);plans.append((src,dest));wanted.append(dest)
            if src.suffix in ['.m','.mm']:sdk_sources.add(dest)
    plans.append((json.dumps(next_state,ensure_ascii=False,indent=2,sort_keys=True).encode('utf-8')+b'\n',state_path))
    def uid(kind,path):
        value=hashlib.sha256((str(project)+'|'+target_id+'|'+kind+'|'+path).encode('utf-8')).hexdigest()[:24].upper()
        return value
    bridge_file_name=re.compile(r'^RootLicenseProjectBridge(?:\s+\d+|\s+\(\d+\)|[-_]\d+)?\.(?:h|m|mm|c|cc|cpp|cxx|swift)$',re.IGNORECASE)
    bridge_source_name=re.compile(r'^RootLicenseProjectBridge(?:\s+\d+|\s+\(\d+\)|[-_]\d+)?\.(?:m|mm|c|cc|cpp|cxx|swift)$',re.IGNORECASE)
    removals=[]
    business_destinations={dest.resolve() for _,dest in plans if dest.suffix.lower() in ['.m','.mm','.c','.cc','.cpp','.cxx','.swift','.h','.hpp'] and dest.parent!=sdk_install}
    for directory in {path.parent for path in business_destinations}:
        for candidate in directory.iterdir():
            if candidate.name in [path.name for path in business_destinations] or not bridge_file_name.fullmatch(candidate.name):continue
            if candidate.is_symlink():fail('旧桥接文件是符号链接，无法安全清理：'+str(candidate))
            if candidate.is_file():removals.append(contained(candidate))
    main_group=data['objects'][data['rootObject']]['mainGroup']
    # Xcode 16 can make a synchronized folder an implicit target member.  Files
    # that we also add explicitly must first be excluded from that implicit
    # membership, otherwise the same implementation may be compiled twice.
    synchronized=[]
    for group_id in target.get('fileSystemSynchronizedGroups',[]):
        group=objects.get(group_id)
        if not isinstance(group,dict) or group.get('isa')!='PBXFileSystemSynchronizedRootGroup':
            fail('Xcode 文件夹同步分组引用无效，尚未修改工程。')
        group_path=path_for(group_id)
        if group_path is None:fail('无法定位 Xcode 文件夹同步分组，尚未修改工程。')
        synchronized.append((group_id,group,contained(group_path)))
    for group_id,group,group_path in synchronized:
        exception_ids=group.get('exceptions',[])
        if not isinstance(exception_ids,list) or any(not isinstance(item,str) for item in exception_ids):
            fail('Xcode 文件夹同步例外列表格式无效，尚未修改工程。')
        covered=[]
        for dest in wanted:
            try:relative=dest.resolve().relative_to(group_path.resolve()).as_posix()
            except ValueError:continue
            if relative not in ['', '.']:covered.append(relative)
        # Finder can leave numbered bridge copies in synchronized folders.
        # Exclude all of them from implicit target membership; the current SDK
        # bridge is added explicitly below.
        for dirname,dirs,names in os.walk(str(group_path)):
            dirs[:]=[d for d in dirs if d not in {'Pods','Carthage','.git','.build','build','DerivedData'} and not d.startswith('RootLicenseSDK-') and not d.startswith('.license-backup-') and not d.endswith('.xcodeproj') and not d.endswith('.xcassets')]
            for name in names:
                if not bridge_source_name.fullmatch(name):continue
                path=pathlib.Path(dirname)/name
                try:relative=path.resolve().relative_to(group_path.resolve()).as_posix()
                except ValueError:continue
                if relative not in ['', '.']:covered.append(relative)
        if not covered:continue
        exception_id=None
        for candidate in exception_ids:
            exception=objects.get(candidate)
            if isinstance(exception,dict) and exception.get('isa')=='PBXFileSystemSynchronizedBuildFileExceptionSet' and exception.get('target')==target_id:
                exception_id=candidate;break
        if exception_id is None:
            exception_id=uid('sync-exception',group_id)
            if exception_id in objects:fail('Xcode 文件夹同步例外 ID 冲突，尚未修改工程。')
            objects[exception_id]={'isa':'PBXFileSystemSynchronizedBuildFileExceptionSet','membershipExceptions':[],'target':target_id}
            group.setdefault('exceptions',[]).append(exception_id)
        exception=objects[exception_id]
        membership=exception.setdefault('membershipExceptions',[])
        if not isinstance(membership,list) or any(not isinstance(item,str) for item in membership):
            fail('Xcode 文件夹同步成员例外格式无效，尚未修改工程。')
        exception['membershipExceptions']=sorted(set(membership+covered))
    def ensure_ref(path):
        rel=path.relative_to(root).as_posix()
        for ident,obj in objects.items():
            if obj.get('isa')=='PBXFileReference':
                found=path_for(ident)
                if found is not None and found.resolve()==path.resolve():return ident
        ident=uid('file',rel)
        if ident in objects:fail('工程 ID 冲突。')
        types={'.m':'sourcecode.c.objc','.mm':'sourcecode.cpp.objcpp','.c':'sourcecode.c.c','.cpp':'sourcecode.cpp.cpp','.cc':'sourcecode.cpp.cpp','.cxx':'sourcecode.cpp.cpp','.h':'sourcecode.c.h','.hpp':'sourcecode.cpp.h','.swift':'sourcecode.swift'}
        objects[ident]={'isa':'PBXFileReference','lastKnownFileType':types.get(path.suffix,'text'),'path':rel,'sourceTree':'SOURCE_ROOT'}
        objects[main_group].setdefault('children',[]).append(ident);return ident
    # Remove target membership for every implementation previously installed
    # in this target's dedicated SDK directory.  Do not derive the old names
    # from the new package: an optional module that was enabled in the previous
    # package is intentionally absent after the user turns that module off.
    # The project backup restores this membership change exactly.
    sdk_implementation_suffixes={'.m','.mm','.c','.cc','.cpp','.cxx','.swift'}
    removed_bridge=[]
    for build_id in list(sources.get('files',[])):
        entry=objects.get(build_id,{}); ref=entry.get('fileRef'); path=path_for(ref) if ref else None
        ref_name=path.name if path is not None else pathlib.PurePath(str(objects.get(ref,{}).get('path',''))).name
        old_sdk=bool(path and path.suffix.lower() in sdk_implementation_suffixes and path.resolve().parent.name in ['RootLicenseSDK',sdk_dir_name])
        old_bridge=bool(ref_name and bridge_source_name.fullmatch(ref_name))
        if old_sdk or old_bridge:
            sources['files'].remove(build_id)
            if old_bridge:removed_bridge.append(str(path) if path is not None else ref_name)
    for dest in wanted:
        ref=ensure_ref(dest)
        if dest.suffix not in ['.m','.mm','.c','.cc','.cpp','.cxx','.swift']:continue
        ident=next((x for x in sources.get('files',[]) if objects.get(x,{}).get('fileRef')==ref),None)
        if ident is None:
            ident=uid('source',dest.relative_to(root).as_posix())
            if ident in objects and (objects[ident].get('isa')!='PBXBuildFile' or objects[ident].get('fileRef')!=ref):fail('工程编译项 ID 冲突。')
            objects.setdefault(ident,{'isa':'PBXBuildFile','fileRef':ref});sources.setdefault('files',[]).append(ident)
        if dest in sdk_sources:
            per_file=objects[ident].setdefault('settings',{})
            flags=shlex.split(per_file.get('COMPILER_FLAGS',''))
            flags=[f for f in flags if f!='-fno-objc-arc']
            if '-fobjc-arc' not in flags:flags.append('-fobjc-arc')
            per_file['COMPILER_FLAGS']=' '.join(shlex.quote(f) for f in flags)
    config_list=objects[target['buildConfigurationList']]
    project_object=objects[data['rootObject']]
    project_config_list=objects.get(project_object.get('buildConfigurationList'),{})
    project_configs={objects[cid].get('name'):objects[cid] for cid in project_config_list.get('buildConfigurations',[]) if cid in objects}
    for cid in config_list.get('buildConfigurations',[]):
        configuration=objects[cid];settings=configuration.setdefault('buildSettings',{})
        def append(key,values):
            old=settings.get(key,['$(inherited)']);old=[old] if isinstance(old,str) else list(old)
            for value in values:
                if value not in old:old.append(value)
            settings[key]=old
        headers=settings.get('HEADER_SEARCH_PATHS',['$(inherited)']);headers=[headers] if isinstance(headers,str) else list(headers)
        current_sdk_header='$(SRCROOT)/'+sdk_dir_name
        headers=[item for item in headers if item!='$(SRCROOT)/RootLicenseSDK' and not (isinstance(item,str) and item.startswith('$(SRCROOT)/RootLicenseSDK-') and item!=current_sdk_header)]
        for value in ['$(SRCROOT)/'+sdk_dir_name,'$(SRCROOT)/LicenseBusiness']:
            if value not in headers:headers.append(value)
        settings['HEADER_SEARCH_PATHS']=headers
        flags=settings.get('OTHER_LDFLAGS',['$(inherited)'])
        flags=shlex.split(flags) if isinstance(flags,str) else list(flags)
        for framework in ['Foundation','UIKit','Security','LocalAuthentication','CoreGraphics','QuartzCore']:
            if not any(flags[i]=='-framework' and flags[i+1]==framework for i in range(len(flags)-1)):
                flags.extend(['-framework',framework])
        # Keep the injected-library restriction on the final App image only.
        # Adding it to an SDK/dylib would protect the wrong Mach-O, while adding
        # it to Debug would make the customer's normal development loop brittle.
        restrict_flag='-Wl,-add_empty_section,__RESTRICT,__restrict'
        if target.get('productType')=='com.apple.product-type.application' and configuration.get('name') in restrict_configurations and restrict_flag not in flags:
            flags.append(restrict_flag)
        settings['OTHER_LDFLAGS']=flags
        if any(p.suffix=='.swift' for p in wanted):
            bridge_header=sdk_install/'RootLicenseProjectBridge.h'
            if not bridge_header.exists() and bridge_header not in wanted:fail('Swift 混合工程缺少桥接头。')
            has_target_setting='SWIFT_OBJC_BRIDGING_HEADER' in settings
            original=settings.get('SWIFT_OBJC_BRIDGING_HEADER','')
            if not isinstance(original,str):fail('原桥接头设置格式不正确，已停止。')
            project_configuration=project_configs.get(configuration.get('name'))
            if not has_target_setting or original=='$(inherited)':
                if configuration.get('baseConfigurationReference'):
                    fail('目标 '+str(target.get('name',''))+' 的 '+str(configuration.get('name',''))+' 配置通过 xcconfig 继承 Swift 桥接头，无法安全合并；请先在目标 Build Settings 明确 SWIFT_OBJC_BRIDGING_HEADER。')
                if not isinstance(project_configuration,dict):fail('无法解析工程级构建配置，已停止。')
                project_settings=project_configuration.get('buildSettings',{})
                inherited=project_settings.get('SWIFT_OBJC_BRIDGING_HEADER','')
                if not isinstance(inherited,str):fail('工程级 Swift 桥接头设置格式不正确，已停止。')
                if not inherited and project_configuration.get('baseConfigurationReference'):
                    fail('工程 '+str(configuration.get('name',''))+' 配置通过 xcconfig 继承 Swift 桥接头，无法安全合并；请先在目标 Build Settings 明确 SWIFT_OBJC_BRIDGING_HEADER。')
                original=inherited
            if '$(inherited)' in original:fail('Swift 桥接头包含无法安全解析的 $(inherited)，请先在目标 Build Settings 写明实际路径。')
            if len(original)>1 and original[0]==original[-1] and original[0] in ['"',"'"]:original=original[1:-1]
            wrapper_name='LicenseProject-Bridge-'+hashlib.sha256((target_id+'|'+cid).encode('utf-8')).hexdigest()[:12]+'.h'
            wrapper_rel=sdk_dir_name+'/'+wrapper_name
            generated_bridge=contained(root/wrapper_rel)
            if original==wrapper_rel:
                if not generated_bridge.is_file():fail('已接入的配置桥接头丢失，请先恢复备份。')
                content=generated_bridge.read_text(encoding='utf-8')
            elif original:
                cleaned=original.replace('$(SRCROOT)',str(root)).replace('$(PROJECT_DIR)',str(root))
                if '$' in cleaned:fail('原桥接头包含无法解析的构建变量，请先设置为工程内相对路径。')
                original_path=contained(pathlib.Path(cleaned) if os.path.isabs(cleaned) else root/cleaned)
                if not original_path.is_file():fail('无法定位工程原桥接头，已停止。')
                if original_path.resolve()==bridge_header.resolve() or any(original_path.resolve()==path.resolve() for path in removals):content='#include "RootLicenseProjectBridge.h"\n'
                else:
                    relative=os.path.relpath(str(original_path),str(sdk_install))
                    if any(c in relative for c in ['"','\n','\r']):fail('原桥接头路径无法安全引用，已停止。')
                    content='#include "'+relative+'"\n#include "RootLicenseProjectBridge.h"\n'
            else:content='#include "RootLicenseProjectBridge.h"\n'
            plans.append((content.encode('utf-8'),generated_bridge))
            settings['SWIFT_OBJC_BRIDGING_HEADER']=wrapper_rel;settings.setdefault('SWIFT_VERSION','5.0')
    # Remove SDK artifacts left by an earlier package when an optional module
    # is now disabled.  The directory is target-specific and installer-owned;
    # generated bridge wrappers and the state file are either planned again or
    # deliberately outside this SDK source/header suffix set.
    planned_sdk_paths={dest.resolve() for _,dest in plans if dest.parent==sdk_install}
    if sdk_install.is_dir():
        sdk_artifact_suffixes=sdk_implementation_suffixes|{'.h','.hpp'}
        for candidate in sdk_install.iterdir():
            if candidate.is_symlink():fail('已安装的 SDK 文件是符号链接，无法安全清理：'+str(candidate))
            if candidate.is_file() and candidate.suffix.lower() in sdk_artifact_suffixes and candidate.resolve() not in planned_sdk_paths:
                removals.append(contained(candidate))
    for path in sorted(set(removed_bridge)):print('清理旧桥接编译项',path)
    for path in sorted(set(removals)):
        if path.parent==sdk_install:print('备份并移除已关闭模块的旧 SDK 文件',path.relative_to(root))
        else:print('备份并移除所选业务目录的旧桥接文件',path.relative_to(root))
    for src,dest in plans:print('接入',dest.relative_to(root))
    print('目标',target.get('name'),'；会自动备份全部覆盖文件和工程配置。')
    if args.dry_run:return
    stamp=datetime.datetime.now().strftime('%Y%m%d-%H%M%S-%f');backup=root/('.license-backup-'+stamp);backup.mkdir()
    destinations=list(dict.fromkeys([pbx]+[dest for _,dest in plans]+removals));metadata={'root':str(root),'files':[]}
    for dest in destinations:
        rel=dest.relative_to(root).as_posix();metadata['files'].append({'path':rel,'existed':dest.is_file()})
        if dest.is_file():
            saved=backup/'files'/rel;saved.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(dest,saved)
            metadata['files'][-1]['sha256']=hashlib.sha256(saved.read_bytes()).hexdigest()
    (backup/'restore.json').write_text(json.dumps(metadata,ensure_ascii=False,indent=2),encoding='utf-8')
    temp=None
    try:
        for path in removals:
            if path.is_file():path.unlink()
        for src,dest in plans:
            dest.parent.mkdir(parents=True,exist_ok=True)
            if isinstance(src,bytes):dest.write_bytes(src)
            elif src.resolve()!=dest.resolve():shutil.copy2(src,dest)
        with tempfile.NamedTemporaryFile(prefix='.license-project-',suffix='.tmp',dir=str(project),delete=False) as staged:
            temp=pathlib.Path(staged.name);staged.write(plistlib.dumps(data,fmt=plistlib.FMT_XML,sort_keys=True))
        os.replace(str(temp),str(pbx));temp=None
        subprocess.check_call(['/usr/bin/plutil','-lint',str(pbx)])
        if args.verify_build:
            # Keep derived objects and build logs outside the customer's project.
            # The project determines language flags, headers and dependencies.
            with tempfile.TemporaryDirectory(prefix='license-build-check-') as check_dir:
                workspace=pathlib.Path(check_dir)/'LicenseValidation.xcworkspace';workspace.mkdir()
                workspace_xml=ET.Element('Workspace',version='1.0')
                ET.SubElement(workspace_xml,'FileRef',location='absolute:'+str(project))
                ET.ElementTree(workspace_xml).write(str(workspace/'contents.xcworkspacedata'),encoding='utf-8',xml_declaration=True)
                scheme_dir=workspace/'xcshareddata'/'xcschemes';scheme_dir.mkdir(parents=True)
                scheme=ET.Element('Scheme',LastUpgradeVersion='1600',version='1.3')
                action=ET.SubElement(scheme,'BuildAction',parallelizeBuildables='YES',buildImplicitDependencies='YES')
                entries=ET.SubElement(action,'BuildActionEntries')
                entry=ET.SubElement(entries,'BuildActionEntry',buildForTesting='YES',buildForRunning='YES',buildForProfiling='YES',buildForArchiving='YES',buildForAnalyzing='YES')
                product=objects.get(target.get('productReference'),{}).get('path',target.get('productName',target.get('name','')))
                ET.SubElement(entry,'BuildableReference',BuildableIdentifier='primary',BlueprintIdentifier=target_id,BuildableName=str(product),BlueprintName=str(target.get('name')),ReferencedContainer='container:'+str(project))
                ET.ElementTree(scheme).write(str(scheme_dir/'LicenseValidation.xcscheme'),encoding='utf-8',xml_declaration=True)
                command=['/usr/bin/xcodebuild','-workspace',str(workspace),'-scheme','LicenseValidation','-configuration',args.configuration,'-sdk',args.sdk,'-derivedDataPath',str(pathlib.Path(check_dir)/'DerivedData'),'CODE_SIGNING_ALLOWED=NO','build']

                check=subprocess.run(command,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,universal_newlines=True)
                log=check.stdout or ''
                (backup/'build-check.log').write_text(log,encoding='utf-8')
                if check.returncode:fail('编译校验未通过，已恢复本次接入前的工程与源码。完整诊断：'+str(backup/'build-check.log')+'\\n'+log[-8000:])
                print('原工程编译校验通过：'+args.configuration+' / '+args.sdk)

    except BaseException:
        if temp is not None and temp.exists():temp.unlink()
        for item in metadata['files']:
            dest=root/item['path']
            if item['existed']:shutil.copy2(backup/'files'/item['path'],dest)
            elif dest.is_file():dest.unlink()
        raise
    print('接入完成。备份：',backup)
    print('恢复命令：python3 install-project.py',project,'--undo',backup)
if __name__=='__main__':main()
