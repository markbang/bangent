package dev.bangent.app.ui.chat

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollToIndex
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeUp
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextInput
import androidx.lifecycle.viewModelScope
import dev.bangent.app.data.HistoryHttp
import dev.bangent.app.data.ReadingPosition
import dev.bangent.app.data.ReadingPositions
import dev.bangent.app.data.assertHistory
import dev.bangent.app.data.assertHistoryAfter
import dev.bangent.app.data.hit
import dev.bangent.app.data.jsonAnswer
import dev.bangent.app.data.page
import dev.bangent.app.data.pageAfter
import dev.bangent.app.data.pickedFileFromBytes
import dev.bangent.app.data.searchBatch
import dev.bangent.app.data.snapshot
import dev.bangent.app.data.testAnchor
import dev.bangent.app.data.user
import dev.bangent.app.ui.BangentPreviewSurface
import dev.bangent.app.ui.DeviceQualifiers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.flow.MutableStateFlow
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicReference

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], application = Application::class, qualifiers = DeviceQualifiers.EN_LIGHT_412)
class ReadingPositionUiTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private var destination by mutableStateOf<String?>(null)
    private val thread = "thread"
    private val short = "short"
    private val pill = "Scroll to bottom"
    private val list get() = compose.onNodeWithTag(CHAT_THREAD_TAG)

    @Test
    fun reopenedSessionRestoresVisibleRowAndOffsetWithoutBackfillAndSearchDoesNotSave() = HistoryHttp().use { http ->
        val history = CopyOnWriteArrayList<String?>()
        val readAhead = CopyOnWriteArrayList<String?>()
        val epoch = AtomicReference("hist-a")
        val anchorRemoved = AtomicBoolean(false)
        val store = ReadingPositions(compose.activity.applicationContext)
        http.handle { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread" -> jsonAnswer(snapshot(
                    *(40..63).map { index ->
                        if (index == 44 && anchorRemoved.get()) """{"role":"system"}""" else row(index)
                    }.toTypedArray(), before = "${epoch.get()}:40", epoch = epoch.get(),
                ))
                "/api/sessions/short" -> jsonAnswer(snapshot(user("Short independent chat")).replace("\"thread\"", "\"short\""))
                "/api/sessions/thread/search" -> jsonAnswer(searchBatch(hit(1)))
                "/api/sessions/thread/history" -> {
                    val before = request.url.queryParameter("before")
                    if (before == "${epoch.get()}:40") {
                        // Reading near the top of the snapshot reads the page above it; that is not a seek.
                        readAhead += before
                        historyPage(0, 40)
                    } else {
                        history += before
                        request.assertHistory("hist-a:2", trace = "summary")
                        jsonAnswer(page(null, row(0), user("needle in an old saved message")))
                    }
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        show(http)
        open(thread, label(63))
        assertTrue(history.isEmpty())
        compose.onNodeWithText(label(44)).assertDoesNotExist()
        list.performScrollToIndex(5)
        val aligned = offset(44)
        list.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, 20f) }
        compose.onNodeWithContentDescription(pill).assertIsDisplayed()
        val reading = offset(44)
        assertNotEquals(aligned, reading)
        val scope = scope(http, thread)
        val stored = checkNotNull(store.load(scope, testAnchor))
        assertEquals("m44", stored.block)
        assertTrue(stored.offset < 0)

        close()
        open(thread, label(44))
        assertEquals(reading, offset(44), 1f)
        close()
        open(short, "Short independent chat")
        compose.onNodeWithContentDescription(pill).assertDoesNotExist()
        close()
        open(thread, label(44))
        assertEquals(reading, offset(44), 1f)
        assertTrue(history.isEmpty())

        compose.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).performClick()
        compose.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput("needle")
        await("1")
        compose.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag(CHAT_HISTORY_FOCUS_TAG), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        assertEquals(stored, store.load(scope, testAnchor))
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertDoesNotExist()
        assertEquals(reading, offset(44), 1f)
        assertEquals(stored, store.load(scope, testAnchor))
        close()
        open(thread, label(44))
        assertEquals(reading, offset(44), 1f)
        assertEquals(listOf("hist-a:2"), history.toList())

        close()
        anchorRemoved.set(true)
        open(thread, label(63))
        compose.onNodeWithContentDescription(pill).assertDoesNotExist()
        assertEquals(null, store.load(scope, testAnchor))
        close()
        store.save(scope, testAnchor, stored)
        epoch.set("hist-b")
        open(thread, label(63))
        compose.onNodeWithContentDescription(pill).assertDoesNotExist()
        assertEquals(listOf("hist-a:2"), history.toList())
    }

    @Test
    fun backFromOldSearchMatchKeepsTheLiveOffsetEvenNearTheTail() = HistoryHttp().use { http ->
        val anchor = compose.onNodeWithText(label(61))
        val store = ReadingPositions(compose.activity.applicationContext)
        val scope = scope(http, thread)
        val history = CopyOnWriteArrayList<String?>()
        http.handle { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread" -> jsonAnswer(snapshot(*(40..63).map(::row).toTypedArray(), before = "hist-a:40"))
                "/api/sessions/thread/search" -> jsonAnswer(searchBatch(hit(1)))
                "/api/sessions/thread/history" -> {
                    history += request.url.queryParameter("before")
                    request.assertHistory("hist-a:2", trace = "summary")
                    jsonAnswer(page(null, row(0), user("needle in an old saved message")))
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        val filename = "notes.txt"
        show(http, filename)
        open(thread, label(63))
        val tail = anchor.assertIsDisplayed().fetchSemanticsNode().positionInWindow.y
        list.performSemanticsAction(SemanticsActions.ScrollBy) { it(0f, -48f) }
        compose.waitForIdle()
        val before = anchor.assertIsDisplayed().fetchSemanticsNode().positionInWindow.y
        val viewport = list.fetchSemanticsNode().boundsInWindow
        assertEquals(tail + 48f, before, 2f)
        assertEquals(null, store.load(scope, testAnchor))
        compose.onNodeWithContentDescription(pill).assertDoesNotExist()

        compose.onNodeWithTag(CHAT_SEARCH_OPEN_TAG).performClick()
        compose.onNodeWithTag(CHAT_SEARCH_INPUT_TAG).performTextInput("needle")
        await("1")
        compose.onNodeWithTag(CHAT_SEARCH_NEXT_TAG).performClick()
        compose.waitUntil(5_000) { compose.onAllNodes(hasTestTag(CHAT_HISTORY_FOCUS_TAG), useUnmergedTree = true).fetchSemanticsNodes().isNotEmpty() }
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertIsDisplayed()
        compose.runOnIdle { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.onNodeWithTag(CHAT_SEARCH_BAR_TAG).assertDoesNotExist()
        assertEquals(viewport, list.fetchSemanticsNode().boundsInWindow)
        assertEquals("Back from search moved the live message inside its settled viewport", before,
            anchor.assertIsDisplayed().fetchSemanticsNode().positionInWindow.y, 2f)
        assertEquals("UNSAVED DRAFT", compose.onNodeWithContentDescription("Message Bangent…").assertIsDisplayed()
            .fetchSemanticsNode().config[SemanticsProperties.EditableText].text)
        compose.onNodeWithText(filename).assertIsDisplayed()
        assertEquals(null, store.load(scope, testAnchor))
        assertEquals(listOf("hist-a:2"), history.toList())
    }

    /** History far before the snapshot (rows 40–63): pages before 13, and forward from 13 until they overlap the tail. */
    private fun farHistory(http: HistoryHttp, reads: MutableList<String>, unavailable: String? = null) = http.handle { request ->
        when (request.url.encodedPath) {
            "/api/sessions/thread" -> jsonAnswer(snapshot(*(40..63).map(::row).toTypedArray(), before = "hist-a:40"))
            "/api/sessions/thread/history" -> {
                val before = request.url.queryParameter("before")
                val after = request.url.queryParameter("after")
                if (before != null) {
                    reads += "before:$before"
                    request.assertHistory(before, trace = "summary")
                    if (before == "hist-a:13") historyPage(0, 13) else jsonAnswer("{}", 404)
                } else {
                    reads += "after:$after"
                    request.assertHistoryAfter(checkNotNull(after))
                    when (after) {
                        unavailable -> jsonAnswer("{}", 503)
                        "hist-a:13" -> laterPage(13, 20)
                        "hist-a:20" -> laterPage(20, 30)
                        "hist-a:30" -> laterPage(30, 45)
                        else -> jsonAnswer("{}", 404)
                    }
                }
            }
            else -> jsonAnswer("{}", 404)
        }
    }

    @Test
    fun oldBookmarkReadsForwardFromItsPlaceAndScrollingReadsBothWaysUntilItJoinsTheTail() = HistoryHttp().use { http ->
        val reads = CopyOnWriteArrayList<String>()
        val store = ReadingPositions(compose.activity.applicationContext)
        farHistory(http, reads)
        val saved = ReadingPosition("m14", -14)
        store.save(scope(http, thread), testAnchor, saved)
        show(http)
        open(thread, label(14))
        assertEquals("after:hist-a:13", reads.first())
        compose.onNodeWithContentDescription(pill).assertIsDisplayed()
        compose.onNodeWithText(label(63)).assertDoesNotExist()
        assertEquals(saved, store.load(scope(http, thread), testAnchor))

        scrollUntil({ shown(label(0)) }) { list.performScrollToIndex(0) }
        compose.onNodeWithTag(CHAT_HISTORY_START_TAG).assertDoesNotExist()

        scrollUntil({ shown(label(63)) }) { list.performTouchInput { swipeUp() } }
        assertEquals(setOf("after:hist-a:13", "before:hist-a:13", "after:hist-a:20", "after:hist-a:30"), reads.toSet())
        assertEquals("Each page is read once", 4, reads.size)
        for (row in listOf(14, 40, 44)) {
            list.performScrollToNode(hasText(label(row)))
            assertEquals(1, compose.onAllNodes(hasText(label(row))).fetchSemanticsNodes().size)
        }

        compose.onNodeWithContentDescription(pill).performClick()
        await(label(63))
        close()
        open(thread, label(63))
        compose.onNodeWithContentDescription(pill).assertDoesNotExist()
        assertEquals(4, reads.size)
    }

    @Test
    fun theJumpFromAnOldWindowShownAloneLeavesItForTheTail() = HistoryHttp().use { http ->
        val reads = CopyOnWriteArrayList<String>()
        val store = ReadingPositions(compose.activity.applicationContext)
        farHistory(http, reads, unavailable = "hist-a:20")
        store.save(scope(http, thread), testAnchor, ReadingPosition("m14", -14))
        show(http)
        open(thread, label(14))
        runCatching { compose.waitUntil(15_000) { "after:hist-a:20" in reads } }
            .onFailure {
                val rows = compose.onAllNodes(hasText("Saved", substring = true)).fetchSemanticsNodes()
                    .map { node -> node.config.getOrNull(SemanticsProperties.Text)?.joinToString()?.substringBefore('\n') to node.boundsInRoot.top }
                val end = compose.onAllNodes(hasTestTag(CHAT_HISTORY_END_TAG)).fetchSemanticsNodes().map { node -> node.boundsInRoot }
                throw AssertionError("The window never read past its end; reads were $reads, rows $rows, end edge $end, root ${compose.onRoot().fetchSemanticsNode().boundsInRoot}", it)
            }
        compose.onNodeWithText(label(63)).assertDoesNotExist()
        compose.onNodeWithContentDescription(pill).performClick()
        await(label(63))
        compose.onNodeWithTag(CHAT_HISTORY_END_TAG).assertDoesNotExist()
        compose.onNodeWithText(label(14)).assertDoesNotExist()
        assertEquals(null, store.load(scope(http, thread), testAnchor))
    }

    @Test
    fun leavingWhileAnOldWindowIsPendingCancelsItAndKeepsTheOriginalBookmark() = HistoryHttp().use { http ->
        val started = CountDownLatch(1)
        val release = CountDownLatch(1)
        val position = ReadingPosition("m14", -20)
        val store = ReadingPositions(compose.activity.applicationContext)
        val scope = scope(http, thread)
        store.save(scope, testAnchor, position)
        http.handle { request ->
            when (request.url.encodedPath) {
                "/api/sessions/thread" -> jsonAnswer(snapshot(*(40..63).map(::row).toTypedArray(), before = "hist-a:40"))
                "/api/sessions/short" -> jsonAnswer(snapshot(user("Short independent chat")).replace("\"thread\"", "\"short\""))
                "/api/sessions/thread/history" -> {
                    request.assertHistoryAfter("hist-a:13")
                    started.countDown()
                    release.await(10, TimeUnit.SECONDS)
                    laterPage(13, 20)
                }
                else -> jsonAnswer("{}", 404)
            }
        }
        try {
            show(http)
            compose.runOnIdle { destination = thread }
            await(label(40))
            assertTrue("Waiting for old page request", started.await(5, TimeUnit.SECONDS))
            val cancelled = http.cancelled.get()
            close()
            compose.waitUntil(5_000) { http.cancelled.get() > cancelled }
            open(short, "Short independent chat")
            release.countDown()
            assertEquals(position, store.load(scope, testAnchor))
            compose.onNodeWithText(label(14)).assertDoesNotExist()
            close()
            open(thread, label(14))
            assertEquals(position, store.load(scope, testAnchor))
        } finally {
            release.countDown()
        }
    }

    private fun show(http: HistoryHttp, attachment: String? = null) {
        compose.setContent {
            BangentPreviewSurface(darkTheme = false) {
                val id = destination
                if (id == null) Text("Chat list") else key(id) {
                    val scope = rememberCoroutineScope()
                    val context = compose.activity.applicationContext
                    val vm = remember {
                        ChatViewModel(http.api, id, scope, foreground = MutableStateFlow(false),
                            readingPositions = ReadingPositions(context), readingScope = scope(http, id)).apply {
                            if (attachment != null) attach(listOf(pickedFileFromBytes(attachment, "text/plain", byteArrayOf(65))))
                        }
                    }
                    DisposableEffect(vm) { onDispose { vm.viewModelScope.cancel() } }
                    ChatScreen(vm, { destination = null }, {}, {})
                }
            }
        }
    }

    private fun open(id: String, visible: String) {
        compose.runOnIdle { destination = id }
        await(visible)
    }

    private fun close() {
        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Chat list").assertIsDisplayed()
    }

    /** Scrolls as a reader would until `done`; the pages it reads arrive over real HTTP, not as idle work. */
    private fun scrollUntil(done: () -> Boolean, scroll: () -> Unit) {
        val deadline = System.currentTimeMillis() + 15_000
        while (!done()) {
            check(System.currentTimeMillis() < deadline) {
                "Still not there after 15 s of scrolling; showing " + compose.onAllNodes(hasText("Saved", substring = true)).fetchSemanticsNodes()
                    .map { it.config.getOrNull(SemanticsProperties.Text)?.joinToString()?.substringBefore('\n') }
            }
            scroll()
            compose.waitForIdle()
            Thread.sleep(50)
        }
    }

    private fun shown(text: String) = compose.onAllNodes(hasText(text)).fetchSemanticsNodes().any { it.boundsInRoot.height > 0f }

    private fun await(text: String) {
        compose.waitUntil(5_000) { compose.onAllNodes(hasText(text)).fetchSemanticsNodes().any { it.boundsInRoot.height > 0f } }
    }

    private fun offset(index: Int): Float = compose.onNodeWithText(label(index)).assertIsDisplayed()
        .fetchSemanticsNode().positionInRoot.y - list.fetchSemanticsNode().positionInRoot.y

    private fun label(index: Int) = "Saved $index\nViewport fixture line\nMore lines for a measurable row"
    private fun row(index: Int) = user(label(index))
    private fun historyPage(base: Int, end: Int) = jsonAnswer(page(
        if (base == 0) null else "hist-a:$base", *(base until end).map(::row).toTypedArray(),
    ))
    private fun laterPage(base: Int, end: Int) = jsonAnswer(pageAfter("hist-a:$end", *(base until end).map(::row).toTypedArray()))
    private fun scope(http: HistoryHttp, id: String) = ReadingPositions.scope(http.origin, "owner@example.test", id)
}
