"""Document-store API for the KRX translation board (mirrors the page's db paths)."""
import base64
import json
import os
import re

import boto3
from boto3.dynamodb.conditions import Key

TABLE = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
LAMBDA = boto3.client("lambda")
DETECTOR = os.environ.get("DETECTOR_FN", "")
ROOTS = {"decisions", "updates", "current", "meta", "jobs", "addenda"}
S3 = boto3.client("s3")
BUCKET = os.environ.get("BUCKET", "")
MAX_UPLOAD = 4_000_000
SEG = re.compile(r"^[\w.\-:]{1,128}$")
MAX_BODY = 350_000


def resp(code, body=None):
    return {"statusCode": code, "headers": {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"},
            "body": json.dumps(body if body is not None else {}, ensure_ascii=False)}


def check(path, want_doc):
    segs = (path or "").split("/")
    if not path or len(path) > 512 or segs[0] not in ROOTS or not all(SEG.match(s) for s in segs):
        return None
    if (len(segs) % 2 == 0) != want_doc:
        return None
    return segs


def body_json(event):
    raw = event.get("body") or ""
    if event.get("isBase64Encoded"):
        raw = base64.b64decode(raw).decode("utf-8")
    if len(raw) > MAX_BODY:
        raise OverflowError
    b = json.loads(raw or "{}")
    if not isinstance(b, dict):
        raise ValueError
    return b


def handler(event, context):
    method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
    route = event.get("rawPath", "")
    qs = event.get("queryStringParameters") or {}
    path = qs.get("path", "")

    if route == "/api/coll" and method == "GET":
        if not check(path, False):
            return resp(400, {"error": "bad_path"})
        out, kw = {}, {"KeyConditionExpression": Key("coll").eq(path)}
        while True:
            r = TABLE.query(**kw)
            for it in r.get("Items", []):
                out[it["id"]] = json.loads(it["data"])
            if "LastEvaluatedKey" not in r:
                break
            kw["ExclusiveStartKey"] = r["LastEvaluatedKey"]
        return resp(200, out)

    if route == "/api/doc":
        segs = check(path, True)
        if not segs:
            return resp(400, {"error": "bad_path"})
        key = {"coll": "/".join(segs[:-1]), "id": segs[-1]}
        if method == "GET":
            it = TABLE.get_item(Key=key).get("Item")
            return resp(200, json.loads(it["data"])) if it else resp(404, {"error": "not_found"})
        if method in ("PUT", "PATCH"):
            try:
                b = body_json(event)
            except OverflowError:
                return resp(413, {"error": "too_large"})
            except ValueError:
                return resp(400, {"error": "bad_json"})
            if method == "PATCH":
                it = TABLE.get_item(Key=key, ConsistentRead=True).get("Item")
                if not it:
                    return resp(404, {"error": "not_found"})
                b = {**json.loads(it["data"]), **b}
            data = json.dumps(b, ensure_ascii=False)
            if len(data.encode()) > MAX_BODY:
                return resp(413, {"error": "too_large"})
            TABLE.put_item(Item={**key, "data": data})
            return resp(200, {"ok": True})
        if method == "DELETE":
            TABLE.delete_item(Key=key)
            return resp(200, {"ok": True})
        return resp(405, {"error": "method_not_allowed"})

    if route == "/api/sin" and method == "POST":
        raw = event.get("body") or ""
        if event.get("isBase64Encoded"):
            raw = base64.b64decode(raw).decode("utf-8")
        if len(raw) > MAX_UPLOAD * 4 // 3 + 2000:
            return resp(413, {"error": "too_large"})
        try:
            b = json.loads(raw)
            data = base64.b64decode(b["data"])
        except Exception:
            return resp(400, {"error": "bad_body"})
        no, date, fn = str(b.get("no", "")), str(b.get("date", "")), str(b.get("filename", ""))[:200]
        if not re.match(r"^\d{2}$", no) or (date and not re.match(r"^\d{4}-\d{2}-\d{2}$", date)):
            return resp(400, {"error": "bad_params"})
        if not re.search(r"\.hwpx?$", fn, re.I) or len(data) > MAX_UPLOAD:
            return resp(400, {"error": "bad_file"})
        import uuid
        jid = uuid.uuid4().hex[:16]
        key = f"uploads/{jid}"
        S3.put_object(Bucket=BUCKET, Key=key, Body=data)
        TABLE.put_item(Item={"coll": "jobs", "id": jid, "data": json.dumps({"status": "queued"})})
        LAMBDA.invoke(FunctionName=DETECTOR, InvocationType="Event",
                      Payload=json.dumps({"sinJob": {"id": jid, "no": no, "date": date, "startDate": str(b.get("startDate", "")), "filename": fn, "s3key": key}}).encode())
        return resp(202, {"id": jid})

    if route == "/api/ai" and method == "POST":
        try:
            b = body_json(event)
        except OverflowError:
            return resp(413, {"error": "too_large"})
        except ValueError:
            return resp(400, {"error": "bad_json"})
        prompt = str(b.get("prompt", ""))
        if not prompt or len(prompt) > 300_000:
            return resp(413 if prompt else 400, {"error": "bad_prompt"})
        import uuid
        jid = "ai-" + uuid.uuid4().hex[:16]
        TABLE.put_item(Item={"coll": "jobs", "id": jid, "data": json.dumps({"status": "queued"})})
        LAMBDA.invoke(FunctionName=DETECTOR, InvocationType="Event", Payload=json.dumps({"aiJob": {"id": jid, "prompt": prompt, "json": bool(b.get("json"))}}).encode())
        return resp(202, {"id": jid})

    if route == "/api/job/run" and method == "POST":
        if not DETECTOR:
            return resp(501, {"error": "no_detector"})
        LAMBDA.invoke(FunctionName=DETECTOR, InvocationType="Event", Payload=json.dumps({"trigger": "manual"}).encode())
        return resp(202, {"ok": True})

    return resp(404, {"error": "not_found"})
