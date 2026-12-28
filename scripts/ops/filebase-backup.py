#!/usr/bin/env python3
"""Backs up FAX CHAIN IPFS files to Filebase (free plan) as one directory archive.
Every file keeps its original CID. Installed as /opt/ops/filebase-backup.py."""
import base64,json,subprocess
env=dict(l.strip().split("=",1) for l in open("/opt/ops/filebase.env") if "=" in l)
key,secret,bucket=base64.b64decode(env["FILEBASE_IPFS_TOKEN"]).decode().split(":")
def ipfs(*a): return subprocess.run(["docker","exec","ipfs-archive","ipfs",*a],capture_output=True,check=True,timeout=300).stdout
def s3(path,*args):
    conf='user = "%s:%s"\n'%(key,secret)   # via stdin, so it never shows in the process list
    return subprocess.run(["curl","-sS","-K","-","--aws-sigv4","aws:amz:us-east-1:s3",*args,"https://s3.filebase.com/%s/%s"%(bucket,path)],input=conf.encode(),capture_output=True,check=True,timeout=600).stdout.decode()
def backup(cids,name):
    """cids: {filename: cid}. Uploads them as one directory and returns its CID."""
    work="/fax-backup-"+name
    subprocess.run(["docker","exec","ipfs-archive","ipfs","files","rm","-r",work],capture_output=True)
    ipfs("files","mkdir",work)
    for f,c in sorted(cids.items()): ipfs("files","cp","/ipfs/"+c,work+"/"+f)
    root=ipfs("files","stat","--hash",work).decode().strip()
    ipfs("pin","add",root)
    car="/tmp/%s.car"%name
    with open(car,"wb") as fh: fh.write(ipfs("dag","export",root))
    out=s3(name+".car","-w","\n%{http_code}","-T",car,"-H","x-amz-meta-import: car")
    assert out.endswith("200"),out[-400:]
    head=s3(name+".car","-I")
    got=next((l.split(":",1)[1].strip() for l in head.splitlines() if l.lower().startswith("x-amz-meta-cid:")),None)
    assert got==root,"Filebase reports %s, expected %s\n%s"%(got,root,head[:600])
    return root
if __name__=="__main__":
    index=json.load(open("/root/backups/metadata-upgrade/index.json"))["tokens"]
    new={m["tokenId"]:m["to"] for m in json.load(open("/root/backups/metadata-upgrade/manifest.json"))}
    cids={}
    for t in index:
        n=t["tokenId"]
        for f,u in (("%04d-image"%n,t["image"]),("%04d.json"%n,t["tokenURI"]),("%04d-v2.json"%n,new[n])):
            cids[f]=u.replace("ipfs://","")
    print(len(cids),"files; directory CID",backup(cids,"fax-0001-0076"),"confirmed by Filebase")
