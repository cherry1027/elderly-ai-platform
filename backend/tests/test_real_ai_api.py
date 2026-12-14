"""Offline API integration. Synthetic gateways/providers are never live proof."""

from datetime import datetime, timezone
from io import BytesIO
from types import SimpleNamespace
from uuid import UUID, uuid4
import hashlib
import json
import wave

from fastapi.testclient import TestClient
import httpx
from pydantic import SecretStr
import pytest

from app.api.real_ai import get_real_gateway
from app.api.dependencies import get_current_user
from app.core.config import Settings
from app.core.errors import APIError
from app.main import create_app
from app.schemas.real_ai import RealTranscript, RealMessage, RealDraft, RealTurn
from app.services.audio_upload import Recording
from app.services.auth import AuthenticatedUser
from app.services.conversation_provider import ProviderResult
from app.services.real_ai_resources import validated
from app.services.real_ai_runtime import SpeechCache
from app.services.real_ai_provider import SpeechAudio
from app.services.openai_client import mark_ai_dispatched

OWNER, PROJECT, SESSION, TRANSCRIPT, OTHER = (uuid4() for _ in range(5))
NOW = datetime.now(timezone.utc).isoformat()
PROV = {"mode":"real","provider":"openai","model":"gpt-test","version":1}


class Provider:
    calls = 0
    fail = False

    async def respond(self, text, language, prior, recent_messages=None):
        self.calls += 1
        mark_ai_dispatched()
        if self.fail:
            raise APIError(504,"AI_PROVIDER_TIMEOUT","The AI provider timed out.")
        return ProviderResult("What do you remember about that place?" if language == "en" else "Vad minns du om den platsen?", [])

    async def transcribe(self, path, language):
        self.calls += 1
        mark_ai_dispatched()
        return "I grew up in Bristol." if language == "en" else "Jag växte upp i Malmö."


class FakeGateway:
    """In-memory operation model; SQL invariants have their separate PGlite tests."""
    def __init__(self, language="en"):
        self.language = language
        self.user = AuthenticatedUser(OWNER, SecretStr("synthetic-test-user-token"))
        self.claims, self.results = {}, {}
        self.failures, self.claim_count = 0, 0
        self.owned = True
        self.transcript = {"transcript_id":str(TRANSCRIPT),"project_id":str(PROJECT),"session_id":str(SESSION),
            "language":language,"text":"I grew up in Bristol." if language == "en" else "Jag växte upp i Malmö.",
            "status":"completed","created_at":NOW,"provenance":PROV}

    async def get_owned_session(self, resource_id, active=False):
        if not self.owned or resource_id != SESSION:
            raise APIError(404,"SESSION_NOT_FOUND","Conversation session was not found.")
        return {"id":str(SESSION),"project_id":str(PROJECT),"language":self.language,"status":"active"}

    async def get_project(self, project_id):
        if project_id != PROJECT or not self.owned:
            raise APIError(404,"PROJECT_NOT_FOUND","Story project was not found.")
        return {"id":str(PROJECT),"language":self.language,"title":"My life"}

    async def one(self, table, field, resource_id):
        if table == "real_transcripts" and resource_id == TRANSCRIPT:
            return self.transcript.copy()
        raise APIError(404,"RESOURCE_NOT_FOUND","The requested resource was not found.")

    async def project_memories(self, project_id):
        return []

    async def messages(self, *args, **kwargs):
        return []

    async def claim(self, project_id, session_id, kind, key, fingerprint):
        self.claim_count += 1
        identity = (kind,key)
        if identity in self.claims:
            row = self.claims[identity]
            if row["digest"] != fingerprint:
                raise APIError(409,"REAL_AI_CONFLICT","State changed.")
            return {k:v for k,v in {**row,"claimed":False}.items() if k not in {"claim_token","digest"}}
        row = {"operation_id":str(uuid4()),"kind":kind,"status":"in_progress","claimed":True,
               "claim_token":str(uuid4()),"result":None,"error_code":None,"digest":fingerprint}
        self.claims[identity] = row
        return row.copy()

    async def complete(self, claim, payload, provenance):
        if claim["kind"] == "transcription":
            result = {**self.transcript,"text":payload["text"]}
        else:
            def message(role, sequence):
                return {"id":str(TRANSCRIPT) if role == "user" else str(uuid4()),
                    "project_id":str(PROJECT),"session_id":str(SESSION),"role":role,"language":self.language,
                    "text":self.transcript["text"] if role == "user" else payload["assistant_text"],"sequence":sequence,
                    "source_transcript_id":str(TRANSCRIPT),"created_at":NOW,"provenance":PROV}
            result = {"user_message":message("user",1),"message":message("assistant",2),"memories":[],"mode":"real"}
        for row in self.claims.values():
            if row["operation_id"] == claim["operation_id"]:
                row.update(status="completed",result=result)
        return result

    async def normalize_result(self, kind, row, *, speech_assistant=None):
        return validated({"transcription":RealTranscript,"conversation":RealTurn,"generation":RealDraft}[kind],row)

    async def fail(self, claim, code, *, uncertain=True):
        self.failures += 1
        for row in self.claims.values():
            if row["operation_id"] == claim["operation_id"] and row["status"] == "in_progress":
                row.update(status="uncertain" if uncertain else "failed",error_code=code)

    async def context(self, project_id):
        return {"source_memories":[],"blocking_clarifications":[],"context_token":"a"*64}

    async def generation_context(self, project_id):
        return {"rejected_details": [], **await self.context(project_id)}


@pytest.fixture
def harness():
    def build(language="en", enabled=True):
        gateway, provider = FakeGateway(language), Provider()
        settings = Settings(_env_file=None, supabase_url="https://synthetic.supabase.co", supabase_publishable_key="synthetic-public",
            real_ai_transcription_model="gpt-test",openai_text_model="gpt-test",real_ai_speech_model="gpt-test")
        app = create_app(settings)
        if enabled:
            app.state.real_ai = SimpleNamespace(require=lambda:provider,cache=SpeechCache())
        app.dependency_overrides[get_current_user] = lambda:gateway.user
        app.dependency_overrides[get_real_gateway] = lambda:gateway
        return app,gateway,provider
    return build


@pytest.mark.parametrize("language",["en","sv"])
def test_real_interviewer_replay_is_saved_once_and_preserves_original(language,harness):
    app,gateway,provider = harness(language)
    key = str(uuid4())
    with TestClient(app) as client:
        path = f"/api/v2/story-sessions/{SESSION}/messages"
        first = client.post(path,json={"source_transcript_id":str(TRANSCRIPT),"language":language},headers={"Idempotency-Key":key})
        repeat = client.post(path,json={"source_transcript_id":str(TRANSCRIPT),"language":language},headers={"Idempotency-Key":key})
    assert first.status_code == repeat.status_code == 200
    assert first.json() == repeat.json()
    assert provider.calls == 1
    assert first.json()["mode"] == "real"
    assert first.json()["user_message"]["text"] == gateway.transcript["text"]
    assert first.json()["message"]["language"] == language
    assert first.headers["cache-control"] == "no-store"


def test_ambiguous_failure_is_not_retried_and_returns_reconciliation_id(harness):
    app,gateway,provider = harness()
    provider.fail = True
    with TestClient(app) as client:
        kwargs={"json":{"source_transcript_id":str(TRANSCRIPT),"language":"en"},"headers":{"Idempotency-Key":str(uuid4())}}
        first=client.post(f"/api/v2/story-sessions/{SESSION}/messages",**kwargs)
        second=client.post(f"/api/v2/story-sessions/{SESSION}/messages",**kwargs)
    assert first.status_code == 504 and second.status_code == 409
    assert second.json()["error"]["code"] == "AI_OPERATION_UNCERTAIN"
    assert UUID(first.headers["x-memy-operation-id"]) == UUID(second.headers["x-memy-operation-id"])
    assert provider.calls == gateway.failures == 1


def test_proven_local_rejection_is_failed_instead_of_uncertain(harness):
    app,gateway,provider=harness()
    async def denied(*args,**kwargs):
        raise APIError(429,"AI_RATE_LIMIT","The approved AI request rate was reached.")
    provider.respond=denied
    with TestClient(app) as client:
        response=client.post(f"/api/v2/story-sessions/{SESSION}/messages",
            json={"source_transcript_id":str(TRANSCRIPT),"language":"en"},headers={"Idempotency-Key":str(uuid4())})
    assert response.status_code==429
    assert next(iter(gateway.claims.values()))["status"]=="failed"
    assert gateway.failures==1


@pytest.mark.parametrize("code", ["AI_INVALID_RESPONSE", "CONVERSATION_INVALID_RESPONSE"])
def test_invalid_paid_reply_can_continue_from_the_saved_transcript_without_reusing_the_key(harness, code):
    app, gateway, provider = harness("sv")
    successful = provider.respond
    calls = 0

    async def respond(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            mark_ai_dispatched()
            raise APIError(503, code, "Reply could not be validated.")
        return await successful(*args, **kwargs)

    provider.respond = respond
    key = uuid4()
    body = {"source_transcript_id": str(TRANSCRIPT), "language": "sv"}
    route = f"/api/v2/story-sessions/{SESSION}/messages"
    with TestClient(app) as client:
        failed = client.post(route, json=body, headers={"Idempotency-Key": str(key)})
        repeated = client.post(route, json=body, headers={"Idempotency-Key": str(key)})
        resumed = client.post(route, json=body, headers={"Idempotency-Key": str(uuid4())})
    assert failed.status_code == 503 and failed.json()["error"]["code"] == code
    assert gateway.claims[("conversation", key)]["status"] == "failed"
    assert repeated.status_code == 409 and repeated.json()["error"]["code"] == "AI_OPERATION_FAILED"
    assert resumed.status_code == 200 and resumed.json()["user_message"]["text"] == gateway.transcript["text"]
    assert calls == 2 and gateway.failures == 1


def test_replayed_valid_shape_cannot_return_another_project(harness):
    app,gateway,provider=harness()
    key=uuid4()
    with TestClient(app) as client:
        kwargs={"json":{"source_transcript_id":str(TRANSCRIPT),"language":"en"},"headers":{"Idempotency-Key":str(key)}}
        assert client.post(f"/api/v2/story-sessions/{SESSION}/messages",**kwargs).status_code==200
        result=gateway.claims[("conversation",key)]["result"]
        result["user_message"]["project_id"]=result["message"]["project_id"]=str(OTHER)
        response=client.post(f"/api/v2/story-sessions/{SESSION}/messages",**kwargs)
    assert response.status_code==503
    assert str(OTHER) not in response.text and provider.calls==1


def test_disabled_live_path_does_not_claim_or_call_provider(harness):
    app,gateway,provider=harness(enabled=False)
    with TestClient(app) as client:
        response=client.post(f"/api/v2/story-sessions/{SESSION}/messages",json={"source_transcript_id":str(TRANSCRIPT),"language":"en"},headers={"Idempotency-Key":str(uuid4())})
        status=client.get("/api/v2/capabilities")
    assert response.status_code==503 and response.json()["error"]["code"]=="LIVE_AI_DISABLED"
    assert gateway.claim_count==provider.calls==0
    assert status.json()["enabled"] is False


@pytest.mark.parametrize("payload",[
    {"source_transcript_id":str(TRANSCRIPT),"language":"sv"},
    {"source_transcript_id":str(TRANSCRIPT),"language":"en","user_id":str(OTHER)},
    {"text":"An unsupported typed message","language":"en"},
    {"source_transcript_id":"invalid","language":"en"},
])
def test_invalid_turn_never_reaches_paid_provider(payload,harness):
    app,gateway,provider=harness()
    with TestClient(app) as client:
        response=client.post(f"/api/v2/story-sessions/{SESSION}/messages",json=payload,headers={"Idempotency-Key":str(uuid4())})
    assert response.status_code==422
    assert gateway.claim_count==provider.calls==0


def test_cross_user_recording_denied_before_multipart_read(harness,monkeypatch):
    app,gateway,provider=harness()
    gateway.owned=False
    async def forbidden(*args):
        pytest.fail("Unauthorized audio was read")
    monkeypatch.setattr("app.api.real_ai.read_recording",forbidden)
    with TestClient(app) as client:
        response=client.post(f"/api/v2/story-sessions/{SESSION}/transcribe",content=b"not-a-body",headers={"Idempotency-Key":str(uuid4())})
    assert response.status_code==404 and provider.calls==0


def test_transcription_completes_real_original_and_replays_without_provider(harness,monkeypatch,tmp_path):
    app,gateway,provider=harness()
    async def read(*args):
        return SimpleNamespace(path=tmp_path/"audio.wav",content_sha256="b"*64,language="en")
    monkeypatch.setattr("app.api.real_ai.read_recording",read)
    headers={"Idempotency-Key":str(uuid4())}
    with TestClient(app) as client:
        first=client.post(f"/api/v2/story-sessions/{SESSION}/transcribe",headers=headers)
        repeat=client.post(f"/api/v2/story-sessions/{SESSION}/transcribe",headers=headers)
    assert first.status_code==repeat.status_code==200
    assert first.json()==repeat.json()
    assert first.json()["provenance"]["mode"]=="real" and provider.calls==1


def test_upload_passes_one_owned_recording_validation_to_real_provider(harness, monkeypatch, tmp_path):
    app, gateway, provider = harness("sv")
    checked = Recording(tmp_path / "recording.wav", "sv", "b" * 64, 1.0)
    accepted = []

    async def read(request, directory, language):
        assert language == "sv"
        return checked

    async def transcribe_recording(recording):
        accepted.append(recording)
        return "Jag växte upp i Malmö."

    monkeypatch.setattr("app.api.real_ai.read_recording", read)
    provider.transcribe_recording = transcribe_recording
    headers = {"Idempotency-Key": str(uuid4())}
    with TestClient(app) as client:
        first = client.post(f"/api/v2/story-sessions/{SESSION}/transcribe", headers=headers)
        replay = client.post(f"/api/v2/story-sessions/{SESSION}/transcribe", headers=headers)
    assert first.status_code == replay.status_code == 200
    assert first.json() == replay.json()
    assert accepted == [checked] and provider.calls == 0


def test_draft_generation_requires_reviewed_memories_before_any_cost(harness):
    app,gateway,provider=harness()
    with TestClient(app) as client:
        response=client.post(f"/api/v2/story-projects/{PROJECT}/generate",json={"language":"en","style":"warm","confirm_generation":True},headers={"Idempotency-Key":str(uuid4())})
    assert response.status_code==409 and response.json()["error"]["code"]=="NO_CONFIRMED_MEMORIES"
    assert gateway.claim_count==provider.calls==0


def test_all_thirty_three_private_v2_routes_require_authentication():
    app=create_app(Settings(_env_file=None))
    protected=[]
    for path,item in app.openapi()["paths"].items():
        for method,operation in item.items():
            if path.startswith("/api/v2/") and path!="/api/v2/capabilities":
                assert operation["security"]==[{"SupabaseBearer":[]}]
                protected.append((method,path))
    assert len(protected)==33
    with TestClient(app) as client:
        for method,path in protected:
            path=path.replace("{kind}","photo_upload" if '/actions/' in path else "conversation")
            for name in ("operation_id","session_id","memory_id","project_id","draft_id","message_id","speech_id","export_id","action_key","photo_id","key"):
                path=path.replace("{"+name+"}",str(PROJECT))
            response=client.request(method,path)
            assert response.status_code==401,(method,path,response.text)


@pytest.fixture
def save_memory_client():
    def build(response):
        requests = []
        token = "synthetic-test-user-token"
        public_key = "synthetic-public"

        def supabase(request):
            assert request.method == "POST"
            assert request.url.path == "/rest/v1/rpc/save_real_memory_from_message"
            assert request.headers["apikey"] == public_key
            assert request.headers["Authorization"] == f"Bearer {token}"
            requests.append(json.loads(request.content))
            return response

        app = create_app(Settings(_env_file=None, supabase_url="https://synthetic.supabase.co",
                                  supabase_publishable_key=public_key),
                         transport=httpx.MockTransport(supabase))
        app.dependency_overrides[get_current_user] = lambda: AuthenticatedUser(OWNER, SecretStr(token))
        return TestClient(app), requests

    return build


def saved_excerpt(excerpt):
    timestamp = NOW.replace("+00:00", "Z")
    return {
        "id": str(OTHER), "project_id": str(PROJECT), "session_id": str(SESSION),
        "source_message_id": str(TRANSCRIPT), "fact_type": "event", "value": excerpt,
        "evidence": excerpt, "year": None, "slot": None, "uncertain": False,
        "status": "confirmed", "corrected_value": None, "version": 1,
        "created_at": timestamp, "updated_at": timestamp,
    }


@pytest.mark.parametrize("excerpt", [" Åter till Öland 🐸\n", "🐸" * 1000], ids=["original", "maximum-codepoints"])
def test_save_memory_preserves_exact_words_using_only_the_users_rpc(save_memory_client, excerpt):
    row = saved_excerpt(excerpt)
    client, requests = save_memory_client(httpx.Response(200, json=row))
    with client:
        response = client.post(f"/api/v2/story-sessions/{SESSION}/memories/from-message",
                               json={"source_message_id": str(TRANSCRIPT), "excerpt": excerpt})
    assert response.status_code == 200
    assert response.json() == {**row, "clarification_question": None}
    assert response.headers["cache-control"] == "no-store"
    assert requests == [{"p_session_id": str(SESSION), "p_source_message_id": str(TRANSCRIPT),
                         "p_excerpt": excerpt}]


@pytest.mark.parametrize("change", [
    {"source_message_id": "private-invalid-id"}, {"excerpt": ""}, {"excerpt": " \n\t "},
    {"excerpt": "a\u0000b"}, {"excerpt": "🐸" * 1001}, {"excerpt": 123}, {"owner_id": str(OTHER)},
])
def test_save_memory_invalid_request_never_calls_supabase(save_memory_client, change):
    client, requests = save_memory_client(httpx.Response(500))
    with client:
        response = client.post(f"/api/v2/story-sessions/{SESSION}/memories/from-message",
                               json={"source_message_id": str(TRANSCRIPT), "excerpt": "Private words", **change})
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"
    assert "Private words" not in response.text and "private-invalid-id" not in response.text
    assert not requests


@pytest.mark.parametrize("change", [
    {"session_id": str(OTHER)}, {"source_message_id": str(OTHER)}, {"value": "Different value"},
    {"evidence": "Different evidence"}, {"status": "pending"}, {"uncertain": True},
    {"corrected_value": "Different correction"}, {"clarification_question": "Different question"},
    {"owner_id": str(OTHER)},
])
def test_save_memory_rejects_a_mismatched_or_unsafe_rpc_result(save_memory_client, change):
    excerpt = "Private words"
    client, requests = save_memory_client(httpx.Response(200, json={**saved_excerpt(excerpt), **change}))
    with client:
        response = client.post(f"/api/v2/story-sessions/{SESSION}/memories/from-message",
                               json={"source_message_id": str(TRANSCRIPT), "excerpt": excerpt})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "SUPABASE_UNAVAILABLE"
    assert excerpt not in response.text and "Different" not in response.text
    assert len(requests) == 1


@pytest.mark.parametrize("status,sqlstate,expected_status,error_code", [
    (404, "P0002", 404, "RESOURCE_NOT_FOUND"),
    (400, "22023", 422, "VALIDATION_ERROR"),
    (409, "40001", 409, "REAL_AI_CONFLICT"),
    (401, "PGRST301", 401, "INVALID_ACCESS_TOKEN"),
    (403, "42501", 403, "ACCESS_DENIED"),
    (500, "PGRST202", 503, "SUPABASE_UNAVAILABLE"),
])
def test_save_memory_rpc_failures_do_not_expose_originals_or_upstream_details(
    save_memory_client, status, sqlstate, expected_status, error_code,
):
    excerpt = "Private words"
    client, requests = save_memory_client(httpx.Response(status, json={"code": sqlstate, "message": excerpt}))
    with client:
        response = client.post(f"/api/v2/story-sessions/{SESSION}/memories/from-message",
                               json={"source_message_id": str(TRANSCRIPT), "excerpt": excerpt})
    assert response.status_code == expected_status
    assert response.json()["error"]["code"] == error_code
    assert excerpt not in response.text and sqlstate not in response.text
    assert len(requests) == 1


def test_v2_binary_docs_keep_errors_json_and_wav_pdf_success_types():
    paths=create_app(Settings(_env_file=None)).openapi()["paths"]
    for path,method,status,media in (
        ("/api/v2/story-drafts/{draft_id}/export","post","201","application/pdf"),
        ("/api/v2/story-exports/{export_id}/download","get","200","application/pdf"),
        ("/api/v2/spoken-replies/{speech_id}/audio","get","200","audio/wav"),
    ):
        responses=paths[path][method]["responses"]
        assert media in responses[status]["content"]
        assert "application/json" in responses["503"]["content"]
        assert media not in responses["503"]["content"]


def test_naive_speech_expiry_is_rejected():
    from app.schemas.real_ai import RealSpeech
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        RealSpeech.model_validate({"speech_id":str(uuid4()),"assistant_message_id":str(uuid4()),"language":"en",
            "media_type":"audio/wav","audio_sha256":"a"*64,"audio_size":100,"expires_at":"2026-12-01T00:00:00","status":"ready"})


def test_transient_audio_cache_checks_owner_hash_size_expiry_and_clear():
    clock=[0.0]
    cache=SpeechCache(ttl=5,max_bytes=150,clock=lambda:clock[0])
    data=b"RIFF"+b"x"*60
    sha=hashlib.sha256(data).hexdigest()
    one,two=uuid4(),uuid4()
    cache.put(OWNER,one,data,sha)
    assert cache.get(OWNER,one,sha)==data
    with pytest.raises(APIError) as denied:cache.get(OTHER,one,sha)
    assert denied.value.status_code==410
    cache.put(OWNER,two,data,sha)
    clock[0]=6
    with pytest.raises(APIError):cache.get(OWNER,one,sha)
    assert cache._size==0
    cache.put(OWNER,one,data,sha)
    cache.clear()
    with pytest.raises(APIError):cache.get(OWNER,one,sha)


def test_real_pdf_has_review_notice_and_preserves_legacy_renderer():
    from app.services.pdf_export import RealPdfRenderer,PdfRenderer
    from pypdf import PdfReader
    options=dict(title="Min berättelse",content="Jag växte upp i Malmö.",language="sv",draft_version=1,draft_revision=1)
    real=RealPdfRenderer().render(**options)
    legacy=PdfRenderer().render(**options)
    actual="\n".join(page.extract_text() for page in PdfReader(BytesIO(real.data)).pages)
    old="\n".join(page.extract_text() for page in PdfReader(BytesIO(legacy.data)).pages)
    assert "AI-assisterad" in actual and "simulerad" not in actual
    assert "simulerad" in old
    assert "Malmö" in actual



def test_voice_source_and_both_context_reads_overlap_before_any_claim(harness):
    import asyncio
    app, gateway, provider = harness()
    original_one = gateway.one
    started = set()
    ready = None
    async def join(name):
        nonlocal ready
        if ready is None:
            ready = asyncio.Event()
        assert gateway.claim_count == provider.calls == 0
        started.add(name)
        if len(started) == 3:
            ready.set()
        await asyncio.wait_for(ready.wait(), 1)
    async def source(*args):
        await join("source")
        return await original_one(*args)
    async def context(name):
        await join(name)
        return []
    gateway.one = source
    gateway.project_memories = lambda *args, **kwargs: context("memories")
    gateway.messages = lambda *args, **kwargs: context("messages")
    with TestClient(app) as client:
        response = client.post(f"/api/v2/story-sessions/{SESSION}/messages",
            json={"source_transcript_id": str(TRANSCRIPT), "language": "en"},
            headers={"Idempotency-Key": str(uuid4())})
    assert response.status_code == 200 and started == {"source", "memories", "messages"}
    assert gateway.claim_count == provider.calls == 1


@pytest.mark.parametrize("field,value,status", [("project_id", str(OTHER), 404),
    ("session_id", str(OTHER), 404), ("language", "sv", 422)])
def test_wrong_voice_original_scope_cancels_and_joins_context_before_claim(field, value, status, harness):
    import asyncio
    app, gateway, provider = harness()
    gateway.transcript[field] = value
    original_one = gateway.one
    started, cleaned = set(), set()
    ready = None
    async def source(*args):
        nonlocal ready
        if ready is None:
            ready = asyncio.Event()
        await asyncio.wait_for(ready.wait(), 1)
        return await original_one(*args)
    async def context(name):
        nonlocal ready
        if ready is None:
            ready = asyncio.Event()
        started.add(name)
        if len(started) == 2:
            ready.set()
        try:
            await asyncio.Future()
        finally:
            cleaned.add(name)
    gateway.one = source
    gateway.project_memories = lambda *args, **kwargs: context("memories")
    gateway.messages = lambda *args, **kwargs: context("messages")
    with TestClient(app) as client:
        response = client.post(f"/api/v2/story-sessions/{SESSION}/messages",
            json={"source_transcript_id": str(TRANSCRIPT), "language": "en"},
            headers={"Idempotency-Key": str(uuid4())})
    assert response.status_code == status
    assert started == cleaned == {"memories", "messages"}
    assert gateway.claim_count == provider.calls == 0
