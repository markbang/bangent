package dev.bangent.app.data

import dev.bangent.app.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonObject
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okio.Buffer
import okio.BufferedSink
import java.io.IOException
import java.io.InterruptedIOException
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.atomic.AtomicBoolean
import javax.net.ssl.SSLException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal class PromptDeliveryUnconfirmed(cause: AppFailure) : Exception(cause)

/**
 * The bangent HTTP and SSE API. One instance per server origin; it keeps the cookie and CSRF state the server issues and
 * speaks the same protocol as the web client (self-hosted apps/the web).
 */
class ApiClient(
    val baseUrl: HttpUrl,
    private val client: OkHttpClient,
    private val streamClient: OkHttpClient,
    private val csrfToken: () -> String?,
    private val onUnauthorized: () -> Unit,
) {
    private val json = AppPreferences.json
    private val savedJson = Json(json) { explicitNulls = true; isLenient = false }
    private val origin = originOf(baseUrl)
    private val slowClient: OkHttpClient by lazy { client.newBuilder().readTimeout(10, java.util.concurrent.TimeUnit.MINUTES).build() }

    private fun url(path: String): HttpUrl =
        baseUrl.resolve(path) ?: throw AppFailure.InvalidUrl(UrlProblem.HOST)

    private fun builder(path: String): Request.Builder = builder(url(path))

    private fun builder(target: HttpUrl): Request.Builder = Request.Builder()
        .url(target)
        .header("origin", origin)
        .header("referer", "$origin/")
        .header("user-agent", "Bangent-Android/${BuildConfig.VERSION_NAME}")

    private suspend fun execute(request: Request, authenticated: Boolean, http: OkHttpClient = client): String =
        executeRaw(request, authenticated, http) { it.body?.string().orEmpty() }

    private suspend fun <T> executeRaw(
        request: Request,
        authenticated: Boolean,
        http: OkHttpClient = client,
        boundedError: Boolean = false,
        read: (Response) -> T,
    ): T = suspendCancellableCoroutine { cont ->
        val call = http.newCall(request)
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                cont.resumeWithException(ioFailure(e))
            }

            override fun onResponse(call: Call, response: Response) {
                try {
                    val value = response.use {
                        if (!cont.isActive) return
                        if (!it.isSuccessful) {
                            val errorBody = if (boundedError) it.peekBody(8192).string() else it.body?.string().orEmpty()
                            val failure = failureFrom(it.code, errorBody)
                            if (it.code == 401 && authenticated) onUnauthorized()
                            throw failure
                        }
                        read(it)
                    }
                    cont.resume(value)
                } catch (e: IOException) {
                    cont.resumeWithException(ioFailure(e))
                } catch (e: Exception) {
                    cont.resumeWithException(e)
                }
            }
        })
    }

    private suspend fun awaitCall(call: Call): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isCancelled) return
                cont.resumeWithException(ioFailure(e))
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isCancelled) {
                    response.close()
                    return
                }
                cont.resume(response) { _, abandoned, _ -> abandoned.close() }
            }
        })
    }

    private fun failureFrom(status: Int, text: String): AppFailure {
        val body = runCatching { json.parseToJsonElement(text).jsonObject }.getOrNull()
        val error = body?.get("error")
        val nested = error as? JsonObject
        val simple = (error as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotEmpty() }
        val code = nested?.string("code") ?: simple ?: "http-$status"
        val message = nested?.string("message") ?: simple ?: text.take(500)
        return AppFailure.Http(status, code, message)
    }

    private fun ioFailure(e: IOException): AppFailure = when (e) {
        is UnknownHostException, is ConnectException, is SocketTimeoutException, is InterruptedIOException -> AppFailure.Unreachable
        is SSLException -> AppFailure.Network(e.message ?: "TLS handshake failed.")
        else -> AppFailure.Network(e.message ?: "The connection failed.")
    }

    private inline fun <reified T> decode(text: String): T = try {
        json.decodeFromString<T>(text)
    } catch (e: SerializationException) {
        throw AppFailure.Network("The server sent an unexpected response.")
    } catch (e: IllegalArgumentException) {
        throw AppFailure.Network("The server sent an unexpected response.")
    }

    private fun <T> decode(text: String, deserializer: DeserializationStrategy<T>): T = try {
        json.decodeFromString(deserializer, text)
    } catch (e: SerializationException) {
        throw AppFailure.Network("The server sent an unexpected response.")
    }

    private suspend inline fun <reified T> get(path: String, authenticated: Boolean = true): T =
        decode(execute(builder(path).get().build(), authenticated))

    private suspend inline fun <reified T> get(target: HttpUrl): T =
        executeRaw(builder(target).get().build(), true) { decode(it.body?.string().orEmpty()) }

    /** Every write carries the origin headers and, once the server issued one, the CSRF token. */
    private fun write(method: String, target: HttpUrl, body: RequestBody?, headers: Map<String, String> = emptyMap()): Request {
        val builder = builder(target).header("accept", "application/json")
        csrfToken()?.let { builder.header(CSRF_HEADER, it) }
        headers.forEach { (name, value) -> builder.header(name, value) }
        return builder.method(method, body).build()
    }

    private fun jsonBody(body: String) = body.ifEmpty { "{}" }.toRequestBody(JSON)

    private suspend inline fun <reified T> send(
        method: String,
        path: String,
        body: String = "",
        authenticated: Boolean = true,
    ): T = decode(execute(write(method, url(path), jsonBody(body)), authenticated))

    private suspend inline fun <reified T> send(method: String, target: HttpUrl, body: String = "", http: OkHttpClient = client): T =
        decode(execute(write(method, target, jsonBody(body)), true, http))

    /** `/api/sessions/<id>/<rest>` with every id and name as an escaped path segment. */
    private fun sessionUrl(sessionId: String, vararg rest: String): HttpUrl = baseUrl.newBuilder()
        .addPathSegments("api/sessions")
        .addPathSegment(sessionId)
        .apply { rest.forEach { addPathSegment(it) } }
        .build()

    private fun apiUrl(segments: String): HttpUrl = baseUrl.newBuilder().addPathSegments(segments).build()

    suspend fun health(): HealthDto = get("api/health", authenticated = false)

    suspend fun authState(): AuthStateDto = get("api/auth/state", authenticated = false)

    suspend fun me(): UserEnvelope = get("api/auth/me")

    suspend fun login(email: String, password: String): UserEnvelope = send(
        "POST",
        "api/auth/login",
        json.encodeToString(LoginBody.serializer(), LoginBody(email, password)),
        authenticated = false,
    )

    suspend fun setup(email: String, password: String): UserEnvelope = send(
        "POST",
        "api/auth/setup",
        json.encodeToString(LoginBody.serializer(), LoginBody(email, password)),
        authenticated = false,
    )

    suspend fun logout() = post(url("api/auth/logout"))

    suspend fun sessions(
        before: String? = null,
        archived: Boolean = false,
        query: String? = null,
        limit: Int = 100,
    ): SessionsDto = get(
        apiUrl("api/sessions").newBuilder().apply {
            if (before != null) addQueryParameter("before", before)
            if (archived) addQueryParameter("archived", "1")
            if (!query.isNullOrBlank()) addQueryParameter("q", query)
            addQueryParameter("limit", limit.toString())
        }.build(),
    )

    suspend fun history(sessionId: String, before: String?, compact: Boolean = true): HistoryDto = get(
        sessionUrl(sessionId, "history").newBuilder().apply {
            if (before != null) addQueryParameter("before", before)
            if (compact) addQueryParameter("trace", "summary").addQueryParameter("compact", "1")
        }.build(),
    )

    internal suspend fun searchHistory(sessionId: String, query: String, cursor: String?): HistorySearchBatch = savedRead(
        write("POST", sessionUrl(sessionId, "search"), jsonBody(encode(HistorySearchBody.serializer(), HistorySearchBody(query, cursor, "summary")))),
        HistoryReadBudget(512 * 1024L),
    )

    internal suspend fun savedSnapshot(
        sessionId: String,
        projection: SavedProjection,
        budget: HistoryReadBudget,
    ): SavedSnapshot = savedGet(sessionUrl(sessionId).newBuilder().apply { projection.applyTo(this) }.build(), budget)

    internal suspend fun savedHistoryPage(
        sessionId: String,
        before: String,
        traceEpoch: String,
        projection: SavedProjection,
        budget: HistoryReadBudget,
    ): SavedHistoryPage = savedGet(
        sessionUrl(sessionId, "history").newBuilder().apply {
            addQueryParameter("before", before)
            addQueryParameter("traceEpoch", traceEpoch)
            projection.applyTo(this)
        }.build(),
        budget,
    )

    /** The summary page from `after` toward the newest message, pinned to the transcript revision `traceEpoch`. */
    internal suspend fun savedHistoryAfter(
        sessionId: String,
        after: String,
        traceEpoch: String,
        budget: HistoryReadBudget,
    ): SavedHistoryAfterPage = savedGet(
        sessionUrl(sessionId, "history").newBuilder().apply {
            addQueryParameter("after", after)
            addQueryParameter("traceEpoch", traceEpoch)
            SavedProjection.Summary.applyTo(this)
        }.build(),
        budget,
    )

    internal suspend fun savedTrace(sessionId: String, epoch: String, index: Long, budget: HistoryReadBudget): SavedTracePage =
        savedGet(sessionUrl(sessionId, "trace").newBuilder()
            .addQueryParameter("from", "$epoch:$index")
            .addQueryParameter("end", (index + 1).toString())
            .build(), budget)

    private fun SavedProjection.applyTo(url: HttpUrl.Builder) {
        when (this) {
            SavedProjection.Summary -> url.addQueryParameter("trace", "summary")
            SavedProjection.Compact -> url.addQueryParameter("compact", "1")
            SavedProjection.Raw -> Unit
        }
    }

    private suspend inline fun <reified T> savedGet(target: HttpUrl, budget: HistoryReadBudget): T =
        savedRead(builder(target).header("cache-control", "no-store").get().build(), budget)

    private suspend inline fun <reified T> savedRead(request: Request, budget: HistoryReadBudget): T =
        executeRaw(request, true, boundedError = true) { response ->
            val source = response.body?.source() ?: throw HistoryReadException(HistoryProblem.InvalidResponse)
            val buffer = Buffer()
            while (true) {
                val size = source.read(buffer, minOf(8192L, budget.remaining + 1L))
                if (size == -1L) break
                budget.consume(size)
            }
            try {
                savedJson.decodeFromString<T>(buffer.readUtf8())
            } catch (_: IllegalArgumentException) {
                historyError()
            }
        }

    fun sessionListEvents(onOpen: () -> Unit = {}): Flow<SseEvent> = events(apiUrl("api/sessions"), onOpen = onOpen)

    suspend fun projects(): ProjectsDto = get("api/projects")

    suspend fun createProject(name: String): ProjectEnvelope = send(
        "POST",
        "api/projects",
        encode(CreateProjectBody.serializer(), CreateProjectBody(name)),
    )

    suspend fun deleteProject(projectId: String) {
        execute(write("DELETE", apiUrl("api/projects").newBuilder().addPathSegment(projectId).build(), null), true)
    }

    suspend fun createSession(project: String?): SessionEnvelope = send(
        "POST",
        "api/sessions",
        encode(CreateSessionBody.serializer(), CreateSessionBody(project)),
    )

    suspend fun snapshot(sessionId: String, compact: Boolean = true): SnapshotDto = get(
        sessionUrl(sessionId).newBuilder().apply {
            if (compact) addQueryParameter("trace", "summary").addQueryParameter("compact", "1")
        }.build(),
    )

    private suspend fun patchSession(sessionId: String, body: PatchSessionBody): SessionEnvelope =
        send("PATCH", sessionUrl(sessionId), encode(PatchSessionBody.serializer(), body))

    suspend fun renameSession(sessionId: String, title: String) = patchSession(sessionId, PatchSessionBody(title = title))

    suspend fun archiveSession(sessionId: String, archived: Boolean) = patchSession(sessionId, PatchSessionBody(archived = archived))

    suspend fun shareSession(sessionId: String, shared: Boolean) = patchSession(sessionId, PatchSessionBody(shared = shared))

    /** Only a session without messages may move; the server refuses the rest. */
    suspend fun moveSession(sessionId: String, project: String) = patchSession(sessionId, PatchSessionBody(project = project))

    suspend fun deleteSession(sessionId: String) {
        execute(write("DELETE", sessionUrl(sessionId), null), true)
    }

    /** The public page the owner hands out once a session is shared. */
    fun sharedPage(sessionId: String): String = baseUrl.newBuilder().addPathSegment("s").addPathSegment(sessionId).build().toString()

    suspend fun prompt(
        sessionId: String,
        text: String,
        requestId: String,
        attachments: List<String> = emptyList(),
        behavior: String? = null,
    ): PromptAnswer {
        val payload = jsonBody(encode(PromptBody.serializer(), PromptBody(text = text, requestId = requestId, attachments = attachments, behavior = behavior)))
        val started = AtomicBoolean(false)
        val body = object : RequestBody() {
            override fun contentType() = payload.contentType()
            override fun contentLength() = payload.contentLength()
            override fun isOneShot() = true

            override fun writeTo(sink: BufferedSink) {
                started.set(true)
                payload.writeTo(sink)
            }
        }
        try {
            return decode(execute(write("POST", sessionUrl(sessionId, "prompt"), body), true))
        } catch (failure: AppFailure) {
            if (started.get() && !failure.rejectsPrompt()) throw PromptDeliveryUnconfirmed(failure)
            throw failure
        }
    }

    private fun AppFailure.rejectsPrompt(): Boolean = this is AppFailure.Http && when (status) {
        400 -> code == "invalid-body"
        401 -> code == "unauthorized"
        403 -> code in setOf("cross-origin", "csrf", "not-owner")
        404 -> code in setOf("not-found", "session-not-found", "attachment-not-found")
        409 -> code in setOf("pi-refused", "trust-required")
        else -> false
    }

    suspend fun bash(sessionId: String, command: String, excludeFromContext: Boolean) {
        execute(write("POST", sessionUrl(sessionId, "bash"), jsonBody(encode(BashBody.serializer(), BashBody(command, excludeFromContext)))), true)
    }

    suspend fun abort(sessionId: String) = post(sessionUrl(sessionId, "abort"))

    suspend fun compact(sessionId: String, instructions: String?) =
        post(sessionUrl(sessionId, "compact"), encode(CompactBody.serializer(), CompactBody(instructions)))

    suspend fun forkPoints(sessionId: String): ForkPointsDto = get(sessionUrl(sessionId, "fork-points"))

    suspend fun fork(sessionId: String, entryId: String): SessionEnvelope =
        send("POST", sessionUrl(sessionId, "fork"), encode(ForkBody.serializer(), ForkBody(entryId)))

    suspend fun clone(sessionId: String): SessionEnvelope = send("POST", sessionUrl(sessionId, "clone"))

    suspend fun trust(sessionId: String, choice: String) =
        post(sessionUrl(sessionId, "trust"), encode(TrustBody.serializer(), TrustBody(choice)))

    suspend fun answerUi(sessionId: String, requestId: String, answer: JsonObject) =
        post(sessionUrl(sessionId, "ui", requestId), encode(JsonObject.serializer(), answer))

    suspend fun saveDraft(sessionId: String, draft: String) {
        execute(write("PUT", sessionUrl(sessionId, "draft"), jsonBody(encode(DraftBody.serializer(), DraftBody(draft)))), true)
    }

    suspend fun choices(sessionId: String): ChoicesDto = get(sessionUrl(sessionId, "choices"))

    suspend fun setModel(sessionId: String, provider: String, modelId: String, thinking: String?): ModelStateDto =
        send("POST", sessionUrl(sessionId, "model"), encode(ModelBody.serializer(), ModelBody(provider, modelId, thinking)))

    suspend fun setThinking(sessionId: String, level: String): ModelStateDto =
        send("POST", sessionUrl(sessionId, "thinking"), encode(ThinkingBody.serializer(), ThinkingBody(level)))

    suspend fun stats(sessionId: String): StatsDto = get(sessionUrl(sessionId, "stats"))

    suspend fun trace(sessionId: String, epoch: String, from: Long, end: Long): TraceDetailsDto = get(
        sessionUrl(sessionId, "trace").newBuilder()
            .addQueryParameter("from", "$epoch:$from")
            .addQueryParameter("end", end.toString())
            .build(),
    )

    suspend fun toolResult(sessionId: String, callId: String): ToolResultAnswer =
        get(sessionUrl(sessionId, "tool-result").newBuilder().addQueryParameter("call", callId).build())

    suspend fun directory(sessionId: String, dir: String): DirectoryDto =
        get(sessionUrl(sessionId, "files").newBuilder().addQueryParameter("dir", dir).build())

    suspend fun searchFiles(sessionId: String, query: String): FileListDto =
        get(sessionUrl(sessionId, "files").newBuilder().addQueryParameter("q", query).build())

    /** Which of [paths] exist in the session's project and open in the viewer. */
    suspend fun checkFiles(sessionId: String, paths: List<String>): FileListDto =
        send("POST", sessionUrl(sessionId, "files", "check"), encode(FileCheckBody.serializer(), FileCheckBody(paths)))

    /** A project file's bytes and the type the server reads them as. */
    suspend fun preview(sessionId: String, path: String): PreviewFile = executeRaw(
        builder(sessionUrl(sessionId, "preview").newBuilder().addQueryParameter("path", path).build()).get().build(),
        authenticated = true,
    ) {
        val body = it.body ?: throw AppFailure.Network("The server sent an empty file.")
        PreviewFile(body.contentType()?.let { type -> "${type.type}/${type.subtype}" } ?: "application/octet-stream", body.bytes())
    }

    suspend fun beginUpload(sessionId: String, body: BeginUploadBody): UploadAnswerDto =
        send("POST", sessionUrl(sessionId, "attachments", "uploads"), encode(BeginUploadBody.serializer(), body))

    suspend fun uploadState(sessionId: String, uploadId: String): UploadAnswerDto =
        get(sessionUrl(sessionId, "attachments", "uploads", uploadId))

    /** Appends the chunk that starts at [offset]; the attachment arrives with the last one. */
    suspend fun appendUpload(sessionId: String, uploadId: String, chunk: ByteArray, offset: Long): ChunkAnswerDto = decode(
        execute(
            write(
                "PATCH",
                sessionUrl(sessionId, "attachments", "uploads", uploadId),
                chunk.toRequestBody(OCTETS),
                mapOf("upload-offset" to offset.toString()),
            ),
            true,
        ),
    )

    suspend fun settings(): SettingsDto = get("api/settings")

    suspend fun diagnostics(): DiagnosticsReportDto = get("api/settings/diagnostics")

    suspend fun saveDefaultModel(provider: String, modelId: String): SettingsDto =
        send("PUT", apiUrl("api/settings/model"), encode(DefaultModelBody.serializer(), DefaultModelBody(provider, modelId)))

    suspend fun extensions(): ExtensionsDto = get("api/settings/extensions")

    /** Installing a package runs npm on the server, which can outlast an ordinary read. */
    suspend fun addExtension(name: String): ExtensionsDto =
        send("POST", apiUrl("api/settings/extensions"), encode(ExtensionBody.serializer(), ExtensionBody(name)), slowClient)

    suspend fun removeExtension(name: String): ExtensionsDto =
        send("DELETE", apiUrl("api/settings/extensions"), encode(ExtensionBody.serializer(), ExtensionBody(name)), slowClient)

    suspend fun usage(timeZone: String): UsageReportDto =
        get(apiUrl("api/usage").newBuilder().addQueryParameter("tz", timeZone).build())

    private suspend fun post(target: HttpUrl, body: String = "") {
        execute(write("POST", target, jsonBody(body)), true)
    }

    private fun <T> encode(serializer: kotlinx.serialization.SerializationStrategy<T>, value: T): String =
        json.encodeToString(serializer, value)

    fun sessionEvents(
        sessionId: String,
        cursor: String?,
        compact: Boolean = true,
        onOpen: () -> Unit = {},
    ): Flow<SseEvent> = events(
        sessionUrl(sessionId, "events").newBuilder().apply {
            if (compact) addQueryParameter("trace", "summary").addQueryParameter("compact", "1")
        }.build(),
        cursor,
        onOpen = onOpen,
    )

    private fun events(target: HttpUrl, cursor: String? = null, onOpen: () -> Unit = {}): Flow<SseEvent> = callbackFlow {
        val requestBuilder = builder(target)
            .header("accept", "text/event-stream")
            .header("accept-encoding", "identity")
            .header("cache-control", "no-cache")
        if (cursor != null) requestBuilder.header("last-event-id", cursor)
        val call = streamClient.newCall(requestBuilder.get().build())
        launch(Dispatchers.IO) {
            try {
                awaitCall(call).use {
                    if (it.code == 401) {
                        onUnauthorized()
                        throw AppFailure.Unauthorized
                    }
                    if (!it.isSuccessful) {
                        throw failureFrom(it.code, it.body?.string().orEmpty())
                    }
                    val source = it.body?.source() ?: throw AppFailure.Network("The server sent an empty stream.")
                    onOpen()
                    val parser = SseParser()
                    while (true) {
                        val line = source.readUtf8Line() ?: break
                        val event = parser.feed(line) ?: continue
                        send(event)
                    }
                }
                close()
            } catch (e: IOException) {
                close(AppFailure.Unreachable)
            } catch (failure: AppFailure) {
                close(failure)
            }
        }
        awaitClose { call.cancel() }
    }

    companion object {
        const val CSRF_COOKIE = "bangent_csrf"
        private const val CSRF_HEADER = "x-csrf-token"
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val OCTETS = "application/octet-stream".toMediaType()
    }
}
