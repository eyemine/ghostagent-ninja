#!/usr/bin/env python3
"""Backs up FAX CHAIN IPFS files to Filebase (free plan) as one directory archive.
Every file keeps its original CID. Run from cron as /opt/ops/filebase-backup.py."""
import base64,json,os,subprocess,urllib.request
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
STATE="/opt/ops/filebase-state.json"
NFT="0xcC121BF9E3a13d03EACd55E15495e3E8De61fac5"
FIRST_NEW,BLOCK=77,50   # tokens 1-76 are in the first archive
def post(url,body):
    req=urllib.request.Request(url,json.dumps(body).encode(),{"Content-Type":"application/json","User-Agent":"nftfax-backup"})
    return json.load(urllib.request.urlopen(req,timeout=60))
def token_files(n):
    """{filename: cid} for one token, read from the contract and our IPFS node."""
    h=post("https://base-rpc.publicnode.com",{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":NFT,"data":"0xc87b56dd%064x"%n},"latest"]})["result"][2:]
    uri=bytes.fromhex(h[128:128+2*int(h[64:128],16)]).decode()
    assert uri.startswith("ipfs://"),"token URI is not on IPFS: "+uri
    image=json.loads(ipfs("cat",uri[7:]))["image"]
    assert image.startswith("ipfs://"),"image is not on IPFS: "+image
    files={"%04d.json"%n:uri[7:],"%04d-image"%n:image[7:]}
    for c in files.values(): ipfs("pin","add",c)
    return files
def main():
    """Adds newly minted tokens. Each block of 50 is one archive, rewritten as it fills."""
    state=json.load(open(STATE)) if os.path.exists(STATE) else {str(n):{} for n in range(1,FIRST_NEW)}
    mints=post("http://127.0.0.1:8090/v1/graphql",{"query":"{ NFTFaxCollectibleV2_FaxMinted { mintedTokenId } }"})["data"]["NFTFaxCollectibleV2_FaxMinted"]
    todo=sorted(n for n in (int(m["mintedTokenId"]) for m in mints) if str(n) not in state)
    for block in sorted({(n-FIRST_NEW)//BLOCK for n in todo}):
        start=FIRST_NEW+block*BLOCK
        added={str(n):token_files(n) for n in todo if start<=n<start+BLOCK}
        cids={}
        for n,files in {**state,**added}.items():
            if start<=int(n)<start+BLOCK: cids.update(files)
        root=backup(cids,"fax-%04d-%04d"%(start,start+BLOCK-1))
        state.update(added); json.dump(state,open(STATE,"w"))
        os.remove("/tmp/fax-%04d-%04d.car"%(start,start+BLOCK-1))
        print("backed up tokens",", ".join(added),"directory",root)
    if not os.path.exists(STATE): json.dump(state,open(STATE,"w"))
if __name__=="__main__": main()
