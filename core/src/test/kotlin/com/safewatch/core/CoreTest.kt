package com.safewatch.core

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ProfanityMatcherTest {
    private fun matcher(s: FilterSettings = FilterSettings()) = ProfanityMatcher(s)

    @Test fun findsWordAndItsPosition() {
        val text = "well, shit happens"
        val m = matcher().find(text).single()
        assertEquals("shit", text.substring(m.start, m.end))
        assertEquals(2, m.level)
    }

    @Test fun wholeWordPatternsDoNotMatchInsideOtherWords() {
        val m = matcher(FilterSettings(language = Strictness.HIGH))
        assertFalse(m.containsProfanity("Hello, pass the class notes to the shell"))
        assertFalse(m.containsProfanity("a scrap of paper"))
        assertTrue(m.containsProfanity("what the hell"))
        assertTrue(m.containsProfanity("kiss my ass"))
    }

    @Test fun strictnessDecidesWhichLevelsMatch() {
        val low = matcher(FilterSettings(language = Strictness.LOW, blasphemy = false))
        assertFalse(low.containsProfanity("damn, that is some bullshit"))
        assertTrue(low.containsProfanity("what the FUCK"))
        val medium = matcher(FilterSettings(language = Strictness.MEDIUM, blasphemy = false))
        assertTrue(medium.containsProfanity("bullshit"))
        assertFalse(medium.containsProfanity("damn it"))
        assertTrue(matcher(FilterSettings(language = Strictness.HIGH)).containsProfanity("damn it"))
        assertFalse(matcher(FilterSettings(language = Strictness.OFF)).containsProfanity("fuck"))
    }

    @Test fun compoundsAndApostrophesMatch() {
        assertTrue(matcher().containsProfanity("you motherfucker"))
        assertTrue(matcher().containsProfanity("for Christ's sake"))
    }

    @Test fun blasphemyIsItsOwnSwitch() {
        assertTrue(matcher().containsProfanity("Oh my God, look"))
        assertFalse(matcher(FilterSettings(blasphemy = false)).containsProfanity("Oh my God, look"))
        assertFalse(matcher().containsProfanity("They prayed to God"))
    }

    @Test fun customAndAllowedWords() {
        val m = matcher(FilterSettings(customWords = setOf("Fiddlesticks", "shut up"), allowedWords = setOf("ass")))
        assertTrue(m.containsProfanity("oh fiddlesticks"))
        assertTrue(m.containsProfanity("just Shut  up already"))
        assertFalse(m.containsProfanity("the ass carried the load"))
    }

    @Test fun singleWordsCanBeSwitchedOnOrOff() {
        val allowHell = matcher(FilterSettings(language = Strictness.HIGH, wordChoices = mapOf("hell" to false)))
        assertFalse(allowHell.containsProfanity("what the hell"))
        assertTrue(allowHell.containsProfanity("damn it"))
        val muteDamnOnly = matcher(FilterSettings(language = Strictness.LOW, blasphemy = false, wordChoices = mapOf("damn" to true)))
        assertTrue(muteDamnOnly.containsProfanity("damn it"))
        assertFalse(muteDamnOnly.containsProfanity("oh crap"))
        val keepOmg = matcher(FilterSettings(wordChoices = mapOf("omg" to false)))
        assertFalse(keepOmg.containsProfanity("Oh my God, look"))
        assertTrue(keepOmg.containsProfanity("Jesus Christ, look"))
        // Switching the whole language filter off still mutes nothing.
        assertFalse(matcher(FilterSettings(language = Strictness.OFF, wordChoices = mapOf("damn" to true))).containsProfanity("damn"))
    }

    @Test fun everyBuiltInWordHasItsOwnIdAndAHiddenLetter() {
        assertEquals(WordList.groups.size, WordList.groups.map { it.id }.toSet().size)
        assertTrue(WordList.groups.all { it.label.contains('*') && it.patterns.isNotEmpty() })
    }

    @Test fun alreadyCensoredCaptionsStillCount() {
        assertTrue(matcher().containsProfanity("what the [ __ ] is that"))
        assertTrue(matcher().containsProfanity("oh f*** off"))
        // Whatever the caption writer blanked out is muted at every setting but Off.
        assertTrue(matcher(FilterSettings(language = Strictness.LOW)).containsProfanity("what the [ __ ]"))
        assertFalse(matcher(FilterSettings(language = Strictness.OFF)).containsProfanity("what the [ __ ]"))
    }

    @Test fun everyUsualWayOfBlankingAWordCounts() {
        for (line in listOf("oh sh*t", "you b*tch", "f**k that", "what the f___", "s__t happens", "[bleep] off", "(BLEEPING) car",
            "you [expletive] idiot", "what the @#\$%!", "that is ****", "[\u00a0__\u00a0] this")) {
            assertTrue(matcher().containsProfanity(line))
        }
    }

    @Test fun blanksDashesAndSymbolsInPlaceOfLettersCount() {
        for (line in listOf("what the f--k", "oh sh--t", "you b----", "f--- this", "kiss my *ss", "a\$\$hole", "sh!t happens",
            "you b1tch", "what the #\$%", "[BLEEPED]", "*bleep* off", "<bleep>", "(censored)", "[profanity]", "[swearing]",
            "you ___", "■■■■ you", "what the [__]", "[\u2002__\u2002]", "bullsh*t")) {
            assertTrue(matcher().containsProfanity(line), line)
        }
        // Even with every word switched off by hand, a blanked word is still muted while the language filter is on.
        val noWords = FilterSettings(wordChoices = WordList.groups.associate { it.id to false })
        assertTrue(matcher(noWords).containsProfanity("what the [ __ ]"))
        // A word allowed by name stays allowed when spelled with symbols.
        assertFalse(matcher(FilterSettings(allowedWords = setOf("ass"))).containsProfanity("a\$\$"))
    }

    @Test fun blanksWrittenAsCharacterCodesInCaptionFilesCount() {
        val ttml = "<tt><body><div><p begin=\"00:00:01.000\" end=\"00:00:03.000\">oh f&#42;&#42;k</p>" +
            "<p begin=\"00:00:04.000\" end=\"00:00:06.000\">what the [&nbsp;__&nbsp;]</p></div></body></tt>"
        val cues = CaptionFormats.parse(ttml)
        assertEquals(listOf("oh f**k", "what the [ __ ]"), cues.map { it.text })
        assertEquals(2, CueTagger.tagsFor(cues, matcher()).size)
    }

    @Test fun reverentAndEverydayDashesAreLeftAlone() {
        for (line in listOf("G-d bless you", "He-- he left", "I was a-- a kid", "I-- I can't", "so-- anyway", "e-mail", "x-ray",
            "R&B music", "AT&T", "4x4 truck", "mp4 file", "#blessed", "it's 100%!", "Wow!!!", "self-help", "co-op")) {
            assertFalse(matcher().containsProfanity(line), line)
        }
    }

    @Test fun ordinaryPunctuationIsNotTakenForABlankedWord() {
        for (line in listOf("I--I don't know", "wait--what?", "No!!!!", "5 * 3 * 2", "a_b_c", "snake_case_name", "*laughs*", "[music]",
            "(sighs)", "Rated 4**", "e-mail me @home", "100% sure!!")) {
            assertFalse(matcher().containsProfanity(line))
        }
    }

    @Test fun commonSpellingsAndShorthandAreCaught() {
        for (line in listOf("wtf is that", "effing hell", "stfu", "what a biatch", "bull shite")) assertTrue(matcher().containsProfanity(line))
        // Sincere uses are left alone.
        for (line in listOf("Thank God you're safe", "Dear God, we pray", "Jesus said to them", "she began to sob")) {
            assertFalse(matcher().containsProfanity(line))
        }
    }
}

class SubtitleTest {
    private val srt = "1\r\n00:00:01,000 --> 00:00:03,500\r\n<i>Hello</i> there\r\nfriend\r\n\r\n" +
        "2\r\n00:01:02,250 --> 00:01:04,000\r\n{\\an8}Second line\r\n"

    @Test fun parsesSrt() {
        val cues = SubtitleParser.parse(srt)
        assertEquals(listOf(Cue(1000, 3500, "Hello there friend"), Cue(62250, 64000, "Second line")), cues)
    }

    @Test fun parsesWebVttWithShortTimestamps() {
        val cues = SubtitleParser.parse("WEBVTT\n\n00:05.000 --> 00:07.5\nHi\n\n01:00:00.000 --> 01:00:01.000\nLate")
        assertEquals(listOf(Cue(5000, 7500, "Hi"), Cue(3600000, 3601000, "Late")), cues)
    }

    @Test fun shortCueIsMutedWhole() {
        val tags = CueTagger.tagsFor(Cue(10000, 11000, "Oh shit"), ProfanityMatcher(FilterSettings()))
        assertEquals(listOf(Tag(10000 - CueTagger.EDGE_MS, 11000 + CueTagger.EDGE_MS, Category.LANGUAGE, Action.MUTE, 2, Tag.SOURCE_CAPTIONS)), tags)
    }

    @Test fun longCueMutesOnlyAroundTheWord() {
        // 40 characters over 4 seconds; the word sits at characters 30..34.
        val text = "aaaaaaaaa bbbbbbbbb ccccccccc shit ddddd"
        val tag = CueTagger.tagsFor(Cue(10000, 14000, text), ProfanityMatcher(FilterSettings())).single()
        assertEquals(10000 + 3000 - CueTagger.PAD_BEFORE_MS, tag.startMs)
        assertEquals(10000 + 3400 + CueTagger.PAD_AFTER_MS, tag.endMs)
    }

    @Test fun cleanCueGivesNoTags() {
        assertTrue(CueTagger.tagsFor(Cue(0, 5000, "A perfectly nice day"), ProfanityMatcher(FilterSettings())).isEmpty())
    }

    @Test fun overlappingMutesMerge() {
        val merged = Ranges.merge(listOf(
            Tag(0, 1000, Category.LANGUAGE, Action.MUTE, 1), Tag(900, 2000, Category.LANGUAGE, Action.MUTE, 3),
            Tag(5000, 6000, Category.LANGUAGE, Action.MUTE, 2), Tag(500, 700, Category.NUDITY, Action.BLUR, 2),
        ))
        assertEquals(listOf(
            Tag(0, 2000, Category.LANGUAGE, Action.MUTE, 3), Tag(500, 700, Category.NUDITY, Action.BLUR, 2),
            Tag(5000, 6000, Category.LANGUAGE, Action.MUTE, 2),
        ), merged)
    }

    @Test fun scanSamplesBecomePaddedRanges() {
        val samples = listOf(0L to 0, 1000L to 2, 2000L to 3, 3000L to 0, 4000L to 2, 9000L to 1, 10000L to 0)
        val tags = Ranges.fromSamples(samples, 1000, Category.NUDITY, Action.BLUR)
        assertEquals(listOf(
            Tag(0, 5000, Category.NUDITY, Action.BLUR, 2, Tag.SOURCE_SCAN),
            Tag(1000, 3000, Category.NUDITY, Action.BLUR, 3, Tag.SOURCE_SCAN),
            Tag(8000, 10000, Category.NUDITY, Action.BLUR, 1, Tag.SOURCE_SCAN),
        ), tags)
    }

    @Test fun underwearAroundABareMomentIsOnlyHiddenAtHigh() {
        // Twenty seconds of underwear with one bare moment in the middle.
        val samples = (0L..20L).map { it * 1000 to if (it == 10L) 2 else 1 }
        val tags = Ranges.fromSamples(samples, 1000, Category.NUDITY, Action.BLUR)
        val medium = tags.filter { Strictness.MEDIUM.filters(it.level) }
        assertEquals(listOf(Tag(9000, 11000, Category.NUDITY, Action.BLUR, 2, Tag.SOURCE_SCAN)), medium)
        assertTrue(tags.any { it.level == 1 && it.startMs == 0L && it.endMs == 21000L })
    }
}

class CaptionFormatsTest {
    @Test fun readsTtmlWithClockAndTickTimes() {
        val ttml = """<?xml version="1.0"?><tt xmlns="http://www.w3.org/ns/ttml" ttp:tickRate="10000000"><body><div>
            <p begin="00:00:01.500" end="00:00:03.000">Hello <span>there</span><br/>friend</p>
            <p xml:id="s2" begin="50000000t" end="62500000t">Tick &amp; tock</p>
            <p begin="12.5s" dur="2s">Offset time</p>
            </div></body></tt>"""
        assertTrue(CaptionFormats.recognises(ttml))
        assertEquals(listOf(Cue(1500, 3000, "Hello there friend"), Cue(5000, 6250, "Tick & tock"), Cue(12500, 14500, "Offset time")),
            CaptionFormats.parse(ttml))
    }

    @Test fun readsYouTubeWordTimes() {
        val json = """{"wireMagic":"pb3","events":[{"tStartMs":0,"dDurationMs":500,"id":1},
            {"tStartMs":1200,"dDurationMs":3000,"segs":[{"utf8":"so"},{"utf8":" what","tOffsetMs":320},{"utf8":" now","tOffsetMs":900}]},
            {"tStartMs":5000,"dDurationMs":2000,"segs":[{"utf8":"A whole line\nhere"}]}]}"""
        assertTrue(CaptionFormats.recognises(json))
        assertEquals(listOf(Cue(1200, 1520, "so"), Cue(1520, 2100, "what"), Cue(2100, 3000, "now"), Cue(5000, 7000, "A whole line here")),
            CaptionFormats.parse(json))
    }

    @Test fun readsYouTubeXmlAndPlainSubtitles() {
        assertEquals(listOf(Cue(1200, 4200, "so what")),
            CaptionFormats.parse("""<?xml version="1.0"?><timedtext format="3"><body><p t="1200" d="3000">so <s t="320">what</s></p></body></timedtext>"""))
        val vtt = "WEBVTT\n\n00:05.000 --> 00:07.500\nHi"
        assertTrue(CaptionFormats.recognises(vtt))
        assertEquals(listOf(Cue(5000, 7500, "Hi")), CaptionFormats.parse(vtt))
        assertFalse(CaptionFormats.recognises("{\"status\":\"ok\"}"))
    }

    @Test fun aSwearWordTimedAloneIsMutedAlone() {
        val json = """{"events":[{"tStartMs":10000,"dDurationMs":4000,"segs":[{"utf8":"well"},{"utf8":" shit","tOffsetMs":1500},{"utf8":" happens","tOffsetMs":2100}]}]}"""
        val tag = CueTagger.tagsFor(CaptionFormats.parse(json), ProfanityMatcher(FilterSettings())).single()
        assertEquals(11500 - CueTagger.EDGE_MS, tag.startMs)
        assertEquals(12100 + CueTagger.EDGE_MS, tag.endMs)
    }
}

class FilterEngineTest {
    private val tags = listOf(
        Tag(1000, 2000, Category.LANGUAGE, Action.MUTE, 2),
        Tag(5000, 8000, Category.NUDITY, Action.SKIP, 3),
        Tag(7500, 9000, Category.NUDITY, Action.SKIP, 3),
        Tag(12000, 13000, Category.NUDITY, Action.BLUR, 2),
        Tag(20000, 21000, Category.NUDITY, Action.BLUR, 1, Tag.SOURCE_SCAN),
    )

    @Test fun mutesBlursAndClears() {
        val e = FilterEngine(tags, FilterSettings())
        assertEquals(PlaybackState.CLEAR, e.stateAt(500))
        assertEquals(PlaybackState(mute = true, blur = false, skipToMs = null), e.stateAt(1500))
        assertEquals(PlaybackState.CLEAR, e.stateAt(2000))
        assertEquals(PlaybackState(mute = false, blur = true, skipToMs = null), e.stateAt(12500))
    }

    @Test fun skipLandsPastOverlappingRanges() {
        val e = FilterEngine(tags, FilterSettings())
        assertEquals(9000L, e.stateAt(5000).skipToMs)
        assertEquals(9000L, e.stateAt(8500).skipToMs)
        assertEquals(null, e.stateAt(9000).skipToMs)
    }

    @Test fun settingsDecideWhatIsActive() {
        assertEquals(PlaybackState.CLEAR, FilterEngine(tags, FilterSettings(language = Strictness.LOW)).stateAt(1500))
        assertEquals(PlaybackState.CLEAR, FilterEngine(tags, FilterSettings(nudity = Strictness.OFF)).stateAt(6000))
        assertEquals(PlaybackState.CLEAR, FilterEngine(tags, FilterSettings()).stateAt(20500))
        assertTrue(FilterEngine(tags, FilterSettings(nudity = Strictness.HIGH)).stateAt(20500).blur)
    }

    @Test fun scannedNudityFollowsTheBlurOrSkipSetting() {
        val e = FilterEngine(tags, FilterSettings(nudity = Strictness.HIGH, nudityAction = Action.SKIP))
        assertEquals(21000L, e.stateAt(20500).skipToMs)
        assertTrue(e.stateAt(12500).blur) // marked by hand as blur, stays blur
    }
}

class DetectionTest {
    /** Builds a model output with the given boxes: (anchor, classId, score, cx, cy, w, h). */
    private fun output(numClasses: Int, numAnchors: Int, vararg boxes: FloatArray): FloatArray {
        val out = FloatArray((4 + numClasses) * numAnchors)
        for (b in boxes) {
            val i = b[0].toInt()
            out[i] = b[3]; out[numAnchors + i] = b[4]; out[2 * numAnchors + i] = b[5]; out[3 * numAnchors + i] = b[6]
            out[(4 + b[1].toInt()) * numAnchors + i] = b[2]
        }
        return out
    }

    @Test fun decodesBoxesAndDropsDuplicates() {
        val out = output(18, 10,
            floatArrayOf(0f, 3f, 0.9f, 100f, 100f, 40f, 60f),
            floatArrayOf(1f, 3f, 0.6f, 102f, 101f, 40f, 60f), // same thing, weaker
            floatArrayOf(2f, 1f, 0.8f, 250f, 50f, 30f, 30f),
            floatArrayOf(3f, 4f, 0.1f, 20f, 20f, 10f, 10f),   // under the threshold
        )
        val found = Yolo.decode(out, 18, 10, 0.3f)
        assertEquals(2, found.size)
        assertEquals(Detection(3, 0.9f, 80f, 70f, 120f, 130f), found[0])
        assertEquals(1, found[1].classId)
    }

    @Test fun labelsMapToLevels() {
        assertEquals(18, NudeLabels.names.size)
        assertEquals(3, NudeLabels.levelFor(NudeLabels.names.indexOf("MALE_GENITALIA_EXPOSED")))
        assertEquals(2, NudeLabels.levelFor(NudeLabels.names.indexOf("FEMALE_BREAST_EXPOSED")))
        assertEquals(1, NudeLabels.levelFor(NudeLabels.names.indexOf("FEMALE_BREAST_COVERED")))
        assertEquals(0, NudeLabels.levelFor(NudeLabels.names.indexOf("FACE_FEMALE")))
        assertEquals(0, NudeLabels.levelFor(99))
        assertEquals(0, NudeLabels.maxLevel(emptyList()))
        val face = listOf(Detection(NudeLabels.names.indexOf("FACE_MALE"), 0.9f, 0f, 0f, 1f, 1f))
        assertEquals(0, NudeLabels.maxLevel(face))
        assertEquals(3, NudeLabels.maxLevel(face, facesCount = true))
    }
}

class MediaKeyTest {
    @Test fun sameVideoDifferentLinksShareAKey() {
        val a = MediaKey.forUrl("https://www.youtube.com/watch?v=abc123&t=42s&utm_source=x")
        assertEquals("web:youtube.com/watch?v=abc123", a)
        assertEquals(a, MediaKey.forUrl("https://m.youtube.com/watch?v=abc123"))
        assertEquals(a, MediaKey.forUrl("https://youtu.be/abc123?si=zzz"))
        assertEquals("web:example.com/video/9", MediaKey.forUrl("https://Example.com/video/9/#top"))
        assertEquals("web:netflix.com/watch/8123", MediaKey.forUrl("https://www.netflix.com/watch/8123?trackId=14170286&tctx=1%2C2"))
        assertEquals("web:example.com/play?id=7", MediaKey.forUrl("https://example.com/play?ref=home&id=7&autoplay=1"))
    }

    @Test fun fileNamesAreSafe() {
        val name = MediaKey.fileName(MediaKey.forFile("My Movie (2020).mp4", 123L))
        assertEquals(40, name.length)
        assertTrue(name.all { it.isLetterOrDigit() })
    }
}

class LookAheadTest {
    private fun looked(vararg samples: Pair<Long, Int>) = LookAhead(reachMs = 2000).apply { samples.forEach { add(it.first, it.second) } }

    @Test fun hidesBeforeTheSceneAndForAllOfIt() {
        // Looked at every half second from 0 to 20 s; nudity found from 8 s to 12 s.
        val ahead = LookAhead(reachMs = 2000)
        for (t in 0L..20000L step 500) ahead.add(t, if (t in 8000..12000) 3 else 0)
        assertEquals(0, ahead.levelAt(5500))
        assertEquals(3, ahead.levelAt(6100))  // two seconds before it starts
        assertEquals(3, ahead.levelAt(10000))
        assertEquals(3, ahead.levelAt(13900)) // two seconds after it ends
        assertEquals(0, ahead.levelAt(14600))
        assertEquals(listOf(6000L..14000L), ahead.stretches(1))
    }

    @Test fun aMissedPictureInTheMiddleDoesNotLiftTheBlur() {
        // A scene from 8 s to 14 s in which the detector missed the pictures around 11 s.
        val ahead = LookAhead(reachMs = 2000)
        for (t in 0L..20000L step 500) ahead.add(t, if (t in 8000..14000 && t !in 10500..11500) 2 else 0)
        for (t in 6100L..15900L step 100) assertTrue(ahead.levelAt(t) > 0)
        assertEquals(0, ahead.levelAt(16600))
    }

    @Test fun slowLookingHidesEverythingBetweenAFlaggedPictureAndItsNeighbours() {
        val ahead = looked(0L to 0, 3000L to 2, 6000L to 0, 9000L to 0)
        assertTrue(ahead.levelAt(500) > 0)
        assertTrue(ahead.levelAt(5900) > 0)
        assertEquals(0, ahead.levelAt(6500))
    }

    @Test fun knowsWhatItHasNotLookedAt() {
        val ahead = looked(0L to 0, 1000L to 0, 2000L to 0, 9000L to 0, 10000L to 0)
        assertTrue(ahead.covers(1500))
        assertFalse(ahead.covers(5000)) // a seven-second hole
        assertFalse(ahead.covers(10500)) // past the last look
        assertTrue(ahead.covers(9500))
        assertEquals(1500, ahead.knownAheadOf(500))
        assertEquals(0, ahead.knownAheadOf(20000))
        ahead.clear()
        assertFalse(ahead.covers(1500))
    }

    @Test fun aSecondLookKeepsTheWorseFinding() {
        val ahead = looked(4000L to 2, 4020L to 0)
        assertEquals(2, ahead.levelAt(4000))
        assertEquals(1, ahead.size)
    }
}

class CleanPlanTest {
    private fun tag(s: Long, e: Long, c: Category, a: Action, level: Int = 3, source: String = Tag.SOURCE_MANUAL) = Tag(s, e, c, a, level, source)

    @Test fun mutesBlursAndCutsWhatTheSettingsFilter() {
        val tags = listOf(
            tag(1000, 2000, Category.LANGUAGE, Action.MUTE), tag(1500, 2500, Category.LANGUAGE, Action.MUTE),
            tag(10_000, 20_000, Category.NUDITY, Action.BLUR, source = Tag.SOURCE_SCAN),
            tag(30_000, 40_000, Category.NUDITY, Action.SKIP), tag(35_000, 36_000, Category.LANGUAGE, Action.MUTE),
            tag(50_000, 51_000, Category.LANGUAGE, Action.MUTE, level = 1), // mild: left alone at Medium
        )
        val plan = CleanPlanner.plan(60_000, tags, FilterSettings())
        assertEquals(listOf(1000L..2500L), plan.mute)
        assertEquals(listOf(10_000L..20_000L), plan.blur)
        assertEquals(listOf(0L..30_000L, 40_000L..60_000L), plan.keep)
        assertTrue(plan.mutedAt(2000))
        assertFalse(plan.mutedAt(2600))
        assertTrue(plan.blurredAt(15_000))
        assertFalse(plan.blurredAt(25_000))
        assertEquals("1 word muted, 1 scene blurred, 1 scene cut (10 s)", plan.summary())
    }

    @Test fun scannedNudityIsCutWhenTheViewerChoseSkip() {
        val tags = listOf(tag(0, 5000, Category.NUDITY, Action.BLUR, source = Tag.SOURCE_SCAN))
        val plan = CleanPlanner.plan(20_000, tags, FilterSettings(nudityAction = Action.SKIP))
        assertEquals(listOf(5000L..20_000L), plan.keep)
        assertTrue(plan.blur.isEmpty())
    }

    @Test fun aCleanVideoIsKeptWhole() {
        val plan = CleanPlanner.plan(20_000, emptyList(), FilterSettings())
        assertEquals(listOf(0L..20_000L), plan.keep)
        assertEquals("Nothing needed filtering", plan.summary())
    }
}

class TvLinkTest {
    @Test fun readsDiscoveryAnswers() {
        val answer = "HTTP/1.1 200 OK\r\nCache-Control: max-age=3600\r\nST: roku:ecp\r\nLocation: http://192.168.1.40:8060/\r\nUSN: uuid:roku:ecp:X\r\n\r\n"
        val h = com.safewatch.core.tv.Ssdp.headers(answer)
        assertEquals("http://192.168.1.40:8060/", h["LOCATION"])
        assertTrue(com.safewatch.core.tv.Ssdp.isRoku(h))
        assertFalse(com.safewatch.core.tv.Ssdp.isRoku(mapOf("ST" to "urn:schemas-upnp-org:device:MediaRenderer:1", "SERVER" to "Samsung UPnP")))
        assertTrue(com.safewatch.core.tv.Ssdp.question("roku:ecp").startsWith("M-SEARCH * HTTP/1.1\r\n"))
    }

    @Test fun findsASmartTvsPlaybackControls() {
        val xml = """<?xml version="1.0"?><root xmlns="urn:schemas-upnp-org:device-1-0"><device><friendlyName>[TV] Living Room</friendlyName>
            <serviceList><service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc</controlURL></service>
            <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/upnp/control/AVTransport1</controlURL></service></serviceList></device></root>"""
        val tv = com.safewatch.core.tv.Dlna.fromDescription(xml, "http://192.168.1.50:9197/dmr")!!
        assertEquals("[TV] Living Room", tv.name)
        assertEquals("http://192.168.1.50:9197/upnp/control/AVTransport1", tv.controlUrl)
        assertEquals("192.168.1.50", tv.host)
        assertEquals(null, com.safewatch.core.tv.Dlna.fromDescription("<root><device><friendlyName>Speaker</friendlyName></device></root>", "http://x/"))
    }

    @Test fun asksARokuToPlayTheFile() {
        val roku = com.safewatch.core.tv.TvDevice(com.safewatch.core.tv.TvDevice.Kind.ROKU, "Roku", "http://192.168.1.40:8060/")
        val request = com.safewatch.core.tv.Roku.playRequest(roku, "http://192.168.1.9:4000/abc/video.mp4", "My film")
        assertEquals("http://192.168.1.40:8060/input/15985?t=v&u=http%3A%2F%2F192.168.1.9%3A4000%2Fabc%2Fvideo.mp4&k=(null)&videoName=My+film&videoFormat=mp4", request)
    }

    @Test fun tellsASmartTvWhatToPlayInOrder() {
        // A stand-in TV that records what it is told.
        val heard = java.util.Collections.synchronizedList(ArrayList<String>())
        val server = java.net.ServerSocket(0)
        Thread {
            repeat(3) {
                server.accept().use { s ->
                    val input = s.getInputStream().bufferedReader()
                    var length = 0
                    var action = ""
                    while (true) {
                        val line = input.readLine() ?: break
                        if (line.isEmpty()) break
                        if (line.startsWith("SOAPAction", ignoreCase = true)) action = line.substringAfter('#').trim('"', ' ')
                        if (line.startsWith("Content-Length", ignoreCase = true)) length = line.substringAfter(':').trim().toInt()
                    }
                    val body = CharArray(length)
                    var got = 0
                    while (got < length) { val n = input.read(body, got, length - got); if (n < 0) break; got += n }
                    heard += action + "|" + String(body)
                    s.getOutputStream().write("HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                }
            }
        }.start()
        val tv = com.safewatch.core.tv.TvDevice(com.safewatch.core.tv.TvDevice.Kind.DLNA, "TV", "http://127.0.0.1:${server.localPort}/d", "http://127.0.0.1:${server.localPort}/ctl")
        com.safewatch.core.tv.Dlna.play(tv, "http://192.168.1.9:4000/abc/video.mp4", "Film & more")
        server.close()
        assertEquals(listOf("Stop", "SetAVTransportURI", "Play"), heard.map { it.substringBefore('|') })
        val set = heard[1]
        assertTrue(set.contains("<CurrentURI>http://192.168.1.9:4000/abc/video.mp4</CurrentURI>"))
        assertTrue(set.contains("&lt;dc:title&gt;Film &amp;amp; more&lt;/dc:title&gt;")) // the metadata travels as escaped text
        assertTrue(set.contains("http-get:*:video/mp4:DLNA.ORG_OP=01"))
    }

    @Test fun servesTheFileWholeAndInPieces() {
        val file = java.io.File.createTempFile("clean", ".mp4").apply { writeBytes(ByteArray(100_000) { (it % 251).toByte() }); deleteOnExit() }
        val server = com.safewatch.core.tv.FileServer(file).start(java.net.InetAddress.getLoopbackAddress())
        try {
            val url = server.url("127.0.0.1")
            val whole = java.net.URL(url).openConnection() as java.net.HttpURLConnection
            assertEquals(200, whole.responseCode)
            assertEquals("bytes", whole.getHeaderField("Accept-Ranges"))
            assertEquals("Streaming", whole.getHeaderField("transferMode.dlna.org"))
            assertEquals(100_000, whole.inputStream.readBytes().size)
            val piece = java.net.URL(url).openConnection() as java.net.HttpURLConnection
            piece.setRequestProperty("Range", "bytes=1000-1999")
            assertEquals(206, piece.responseCode)
            assertEquals("bytes 1000-1999/100000", piece.getHeaderField("Content-Range"))
            val bytes = piece.inputStream.readBytes()
            assertEquals(1000, bytes.size)
            assertEquals((1000 % 251).toByte(), bytes[0])
            val end = java.net.URL(url).openConnection() as java.net.HttpURLConnection
            end.setRequestProperty("Range", "bytes=-500")
            assertEquals(500, end.inputStream.readBytes().size)
            val other = java.net.URL("http://127.0.0.1:${server.port}/video.mp4").openConnection() as java.net.HttpURLConnection
            assertEquals(404, other.responseCode) // nothing but the file's own secret address is answered
            assertTrue(server.requests >= 4)
        } finally {
            server.stop()
        }
    }
}

/**
 * Android's regular expressions are not Java's: they reject a "}" or "]" that is not escaped,
 * where Java takes it as a plain character. A pattern that compiles in these tests can still
 * fail on the phone, as one did, silently stopping all muting from caption files. This checks
 * every pattern in the app's source is written the way both accept.
 */
class AndroidRegexTest {
    private fun problem(p: String): String? {
        var i = 0
        var inSet = false
        while (i < p.length) {
            val c = p[i]
            if (c == '\\') {
                // A property such as \p{L} is one item, braces and all.
                if (i + 2 < p.length && (p[i + 1] == 'p' || p[i + 1] == 'P') && p[i + 2] == '{') {
                    i = p.indexOf('}', i) + 1
                    continue
                }
                i += 2
                continue
            }
            if (inSet) {
                when (c) {
                    ']' -> inSet = false
                    '[' -> return "an unescaped [ inside a set"
                    '{', '}' -> return "an unescaped brace inside a set"
                }
            } else {
                when (c) {
                    '[' -> inSet = true
                    ']' -> return "an unescaped ]"
                    '}' -> return "an unescaped }"
                    '{' -> {
                        val q = Regex("\\{\\d+(,\\d*)?\\}").find(p, i)?.takeIf { it.range.first == i } ?: return "an unescaped {"
                        i += q.value.length
                        continue
                    }
                }
            }
            i++
        }
        return null
    }

    private fun unescape(literal: String): String {
        val text = literal.replace(Regex("(?<!\\\\)\\$\\{[^\\}]*\\}|(?<!\\\\)\\$[A-Za-z_]\\w*"), "x")
        val out = StringBuilder()
        var i = 0
        while (i < text.length) {
            val c = text[i]
            if (c == '\\' && i + 1 < text.length) {
                val n = text[i + 1]
                when (n) {
                    'n' -> out.append('\n')
                    't' -> out.append('\t')
                    'u' -> { out.append(text.substring(i + 2, i + 6).toInt(16).toChar()); i += 6; continue }
                    else -> out.append(n)
                }
                i += 2
                continue
            }
            out.append(c)
            i++
        }
        return out.toString()
    }

    @Test fun everyPatternIsWrittenTheWayAndroidAccepts() {
        var dir = java.io.File("").absoluteFile
        while (!java.io.File(dir, "settings.gradle.kts").exists()) dir = dir.parentFile ?: return
        val literal = Regex("Regex\\(\"((?:[^\"\\\\]|\\\\.)*)\"")
        val problems = ArrayList<String>()
        var checked = 0
        for (root in listOf("core/src/main", "app/src/main/java")) {
            for (file in java.io.File(dir, root).walk().filter { it.extension == "kt" }) {
                file.readLines().forEachIndexed { n, line ->
                    for (m in literal.findAll(line)) {
                        checked++
                        val pattern = unescape(m.groupValues[1])
                        problem(pattern)?.let { problems += "${file.name}:${n + 1}: $it in $pattern" }
                    }
                }
            }
        }
        assertTrue(checked > 30)
        assertEquals(emptyList<String>(), problems)
    }

    @Test fun theCheckCatchesWhatAndroidRejects() {
        assertEquals("an unescaped }", problem("<[^>]*>|\\{[^x]*}"))
        assertEquals("an unescaped brace inside a set", problem("\\{[^{}]*\\}"))
        assertEquals("an unescaped ]", problem("\\[ _+ ]"))
        assertEquals(null, problem("\\d{3}\\s*-->[\\[(]x[\\])]"))
    }
}

class StreamInfoTest {
    private val master = """#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"
#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,AUDIO="aac"
low/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,AUDIO="aac"
high/index.m3u8
"""
    private val vod = "#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\na.ts\n#EXTINF:6.0,\nb.ts\n#EXT-X-ENDLIST\n"

    @Test fun readsAnHlsMasterPlaylist() {
        assertEquals(StreamInfo.Kind.HLS, StreamInfo.kindOf(master))
        assertTrue(StreamInfo.hlsIsMaster(master))
        assertEquals(listOf("high/index.m3u8", "low/index.m3u8"), StreamInfo.hlsVariants(master))
        assertEquals(listOf("audio/en.m3u8"), StreamInfo.hlsRenditions(master, "AUDIO"))
        assertEquals(null, StreamInfo.refusal(master, listOf(vod)))
    }

    @Test fun refusesEncryptedAndLiveStreams() {
        val locked = vod.replace("#EXTINF:6.0,\na.ts", "#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:6.0,\na.ts")
        assertEquals(StreamInfo.LOCKED, StreamInfo.refusal(locked))
        assertEquals(StreamInfo.LOCKED, StreamInfo.refusal(master, listOf(locked)))
        assertEquals(StreamInfo.LOCKED, StreamInfo.refusal("#EXTM3U\n#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI=\"skd://x\"\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n"))
        assertEquals(null, StreamInfo.refusal(vod.replace("#EXTINF:6.0,\na.ts", "#EXT-X-KEY:METHOD=NONE\n#EXTINF:6.0,\na.ts")))
        assertEquals(StreamInfo.LIVE, StreamInfo.refusal(vod.replace("#EXT-X-ENDLIST\n", "")))
        assertEquals(StreamInfo.LIVE, StreamInfo.refusal(master, listOf(vod.replace("#EXT-X-ENDLIST\n", ""))))
    }

    @Test fun readsDashManifests() {
        val clear = """<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT10M"><Period/></MPD>"""
        assertEquals(StreamInfo.Kind.DASH, StreamInfo.kindOf(clear))
        assertEquals(null, StreamInfo.refusal(clear))
        val drm = clear.replace("<Period/>", "<Period><AdaptationSet><ContentProtection schemeIdUri=\"urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed\"/></AdaptationSet></Period>")
        assertEquals(StreamInfo.LOCKED, StreamInfo.refusal(drm))
        assertEquals(StreamInfo.LIVE, StreamInfo.refusal(clear.replace("static", "dynamic")))
        assertEquals(null, StreamInfo.kindOf("<html>not a manifest</html>"))
    }
}

class YouTubeLoungeTest {
    @Test fun readsTheTvsMessages() {
        val json = com.safewatch.core.tv.MiniJson.parse("""{"a":[1,2.5,-3e2],"b":"x\"yé\n","c":true,"d":null,"e":{}}""") as Map<*, *>
        assertEquals(listOf(1.0, 2.5, -300.0), json["a"])
        assertEquals("x\"yé\n", json["b"])
        assertEquals(true, json["c"])
        assertTrue(json.containsKey("d") && json["d"] == null)
        // Chunks: a length line, then the JSON, which may run over several lines.
        val chunk1 = """[[0,["c","SID1","",8]
],[1,["S","GS1"]]]"""
        val chunk2 = """[[2,["onStateChange",{"currentTime":"12.5","state":"1"}]]]"""
        val text = "${chunk1.length}\n$chunk1\n${chunk2.length}\n$chunk2\n"
        val got = ArrayList<com.safewatch.core.tv.LoungeMessages.Event>()
        com.safewatch.core.tv.LoungeMessages.read(java.io.BufferedReader(java.io.StringReader(text))) { got += it }
        assertEquals(listOf("c", "S", "onStateChange"), got.map { it.name })
        assertEquals("SID1", got[0].args[0])
        assertEquals("12.5", got[2].data["currentTime"])
        assertEquals(2L, got[2].id)
    }

    @Test fun muteTimesMergeAndComeEarly() {
        val t = com.safewatch.core.tv.TvMuteTimeline(listOf(1000L..2000L, 1800L..2600L, 5000L..5500L), leadMs = 400)
        assertEquals(2, t.count)
        assertFalse(t.mutedAt(500))
        assertTrue(t.mutedAt(650))   // 400 ms early
        assertTrue(t.mutedAt(2500))
        assertFalse(t.mutedAt(2700))
        assertEquals(1000, t.untilChange(3000, 1000))
        assertTrue(t.untilChange(4500, 1000) in 100..150)
    }

    @Test fun followsTheTvBetweenItsReports() {
        var now = 10_000L
        val f = com.safewatch.core.tv.TvYouTubeFollower("abc", listOf(5000L..6000L), listOf(9000L..12000L)) { now }
        fun event(name: String, vararg data: Pair<String, String>) = f.take(com.safewatch.core.tv.LoungeMessages.Event(1, name, listOf(mapOf(*data))))
        event("nowPlaying", "videoId" to "abc", "currentTime" to "4", "state" to "1")
        assertEquals(4000, f.positionMs())
        now += 500
        assertEquals(4500, f.positionMs())
        assertTrue(f.shouldMute()) // the stretch at 5 s is within the lead
        event("onStateChange", "currentTime" to "4.6", "state" to "2")
        now += 10_000
        assertEquals(4600, f.positionMs()) // paused: the clock does not move it
        event("onStateChange", "currentTime" to "8.5", "state" to "1")
        assertFalse(f.shouldMute())
        assertEquals(12000L, f.skipTo())
        event("nowPlaying", "videoId" to "zzz", "currentTime" to "1", "state" to "1")
        assertEquals("zzz", f.otherVideo)
        assertFalse(f.shouldMute())
    }

    @Test fun linksATvAndKeepsItsVideoClean() {
        val tv = FakeLounge().apply { start() }
        try {
            val client = com.safewatch.core.tv.LoungeClient(tv.base)
            val wrong = runCatching { client.pair("999 999 999 999") }.exceptionOrNull() as com.safewatch.core.tv.LoungeException
            assertEquals(404, wrong.status)
            val screen = client.pair("123 456 789 012")
            assertEquals("Living Room TV", screen.name)
            assertEquals("tok1", screen.token)

            tv.token = "tok2" // the link has run out since: the remote must renew it by itself
            var renewed: com.safewatch.core.tv.LoungeScreen? = null
            val follower = com.safewatch.core.tv.TvYouTubeFollower("abc123", listOf(1500L..2500L), listOf(4000L..6000L))
            val said = java.util.Collections.synchronizedList(ArrayList<String>())
            val remote = com.safewatch.core.tv.TvYouTubeRemote(client, screen, follower, startAtMs = 0, hideCaptions = true,
                listener = object : com.safewatch.core.tv.TvYouTubeListener {
                    override fun status(text: String) { said += text }
                    override fun finished(reason: String) { said += "finished: $reason" }
                }, onNewToken = { renewed = it })
            val runner = Thread { remote.run() }.apply { start() }
            Thread.sleep(5200)
            remote.stop()
            runner.join(3000)
            assertEquals("tok2", renewed?.token)
            val names = tv.commands.map { it.second["req0__sc"] }
            assertEquals("setAutoplayMode", names[0])
            assertEquals("setPlaylist", names[1])
            assertEquals("abc123", tv.commands[1].second["req0_videoId"])
            assertTrue("setSubtitlesTrack" in names)
            fun at(name: String, muted: String? = null) = tv.commands.first { it.second["req0__sc"] == name && (muted == null || it.second["req0_muted"] == muted) }.first - tv.startedAt
            // The mute goes out ahead of 1.5 s, the sound comes back near 2.5 s, and the jump past 4 s goes out ahead of it.
            assertTrue(at("setVolume", "true") in 600..1200, "mute at ${at("setVolume", "true")}")
            assertTrue(at("setVolume", "false") in 2100..2600, "unmute at ${at("setVolume", "false")}")
            assertEquals("40", tv.commands.first { it.second["req0__sc"] == "setVolume" }.second["req0_volume"])
            assertTrue(at("seekTo") in 3200..3800, "jump at ${at("seekTo")}")
            assertEquals("6.0", tv.commands.first { it.second["req0__sc"] == "seekTo" }.second["req0_newTime"])
            assertTrue(said.any { it.startsWith("Filtering on Living Room TV") }, said.toString())
            assertTrue(tv.terminated)
        } finally {
            tv.stop()
        }
    }
}

/** A stand-in for YouTube's TV remote service and a TV on it, enough to test against. */
class FakeLounge {
    private val server = java.net.ServerSocket(0)
    val base get() = "http://127.0.0.1:${server.localPort}/api/lounge"
    val commands = java.util.Collections.synchronizedList(ArrayList<Pair<Long, Map<String, String>>>())
    @Volatile var token = "tok1"
    @Volatile var playingAt = 0L
    /** When the video first started playing, in the stand-in's own milliseconds. */
    @Volatile var startedAt = 0L
    @Volatile var terminated = false
    private val queue = java.util.concurrent.LinkedBlockingQueue<String>()
    private var nextId = 10
    private val start = System.nanoTime()
    private fun now() = (System.nanoTime() - start) / 1_000_000

    fun start() {
        Thread {
            while (!server.isClosed) {
                val s = try { server.accept() } catch (e: Exception) { break }
                Thread { try { handle(s) } catch (e: Exception) { /* the client went away */ } }.start()
            }
        }.start()
    }

    fun stop() = server.close()

    private fun str(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""
    private fun obj(vararg kv: Pair<String, String>) = kv.joinToString(",", "{", "}") { str(it.first) + ":" + str(it.second) }

    @Synchronized private fun chunk(vararg events: String): String {
        val json = events.joinToString(",", "[", "]") { "[${nextId++},$it]" }
        return "${json.length}\n$json\n"
    }

    private fun event(name: String, vararg kv: Pair<String, String>) = queue.put(chunk("[${str(name)},${obj(*kv)}]"))

    private fun parse(text: String): Map<String, String> = text.split('&').filter { it.contains('=') }.associate {
        java.net.URLDecoder.decode(it.substringBefore('='), "UTF-8") to java.net.URLDecoder.decode(it.substringAfter('='), "UTF-8")
    }

    private fun position(): String = String.format(java.util.Locale.US, "%.3f", (now() - playingAt) / 1000.0)

    private fun handle(s: java.net.Socket) = s.use {
        val input = java.io.BufferedInputStream(s.getInputStream())
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) { val b = input.read(); if (b < 0) return; head.append(b.toChar()) }
        val (method, target) = head.lines().first().split(" ").let { it[0] to it[1] }
        val length = Regex("(?i)content-length: *(\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
        val form = parse(String(input.readNBytes(length)))
        val path = target.substringBefore('?')
        val query = parse(target.substringAfter('?', ""))
        val out = s.getOutputStream()
        fun reply(status: String, text: String) =
            out.write("HTTP/1.1 $status\r\nContent-Type: text/plain\r\nContent-Length: ${text.toByteArray().size}\r\nConnection: close\r\n\r\n$text".toByteArray())
        when {
            path.endsWith("/pairing/get_screen") ->
                if (form["pairing_code"] == "123456789012") reply("200 OK", """{"screen":{"screenId":"scr1","loungeToken":"tok1","name":"Living Room TV"}}""")
                else reply("404 Not Found", "")
            path.endsWith("/pairing/get_lounge_token_batch") -> reply("200 OK", """{"screens":[{"screenId":"scr1","loungeToken":"$token"}]}""")
            path.endsWith("/pairing/get_screen_availability") -> reply("200 OK", """{"screens":[{"status":"online"}]}""")
            method == "POST" && query["RID"] == "1" -> {
                if (form["loungeIdToken"] != token) { reply("401 Unauthorized", "Expired"); return }
                val devices = """[{"type":"LOUNGE_SCREEN","name":"Living Room TV","deviceInfo":"{\"clientName\":\"TVHTML5\"}"}]"""
                reply("200 OK", chunk("""["c","SID1","",8]""", """["S","GS1"]""", "[\"loungeStatus\",${obj("devices" to devices)}]",
                    "[\"onVolumeChanged\",${obj("volume" to "40", "muted" to "false")}]"))
            }
            method == "GET" -> {
                if (query["SID"] != "SID1" || query["gsessionid"] != "GS1") { reply("400 Unknown SID", "Unknown SID"); return }
                out.write("HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n".toByteArray())
                out.flush()
                val until = now() + 2500 // ends the wait now and then, as YouTube does
                while (now() < until) {
                    val next = queue.poll(50, java.util.concurrent.TimeUnit.MILLISECONDS) ?: continue
                    out.write(next.toByteArray())
                    out.flush()
                }
            }
            method == "POST" && form["TYPE"] == "terminate" -> { terminated = true; reply("200 OK", "") }
            method == "POST" -> {
                commands += now() to form
                when (form["req0__sc"]) {
                    "setPlaylist" -> {
                        playingAt = now() + 100
                        startedAt = playingAt
                        Thread {
                            Thread.sleep(100)
                            event("nowPlaying", "videoId" to form["req0_videoId"].orEmpty(), "currentTime" to "0", "state" to "1")
                        }.start()
                    }
                    "setVolume" -> event("onVolumeChanged", "volume" to form["req0_volume"].orEmpty(), "muted" to form["req0_muted"].orEmpty())
                    "seekTo" -> {
                        val to = form["req0_newTime"]!!.toDouble()
                        playingAt = now() - (to * 1000).toLong()
                        event("onStateChange", "currentTime" to form["req0_newTime"]!!, "state" to "1")
                    }
                    "getNowPlaying" -> event("nowPlaying", "videoId" to "abc123", "currentTime" to position(), "state" to "1")
                }
                reply("200 OK", "ok")
            }
            else -> reply("404 Not Found", "")
        }
    }
}

class SupercleanTest {
    private val family = Superclean.Wishes(setOf("nudity", "profanity", "gore", "sexual_talk"), cut = true)

    @Test fun readsClaudesAnswers() {
        val flags = Superclean.readFlags("Here you go {as asked}:\n```json\n{\"flagged\":[{\"time\":\"0:01:04\",\"what\":\"Nudity\",\"severity\":3}," +
            "{\"time\":\"12:30\",\"kind\":\"gore\"}]}\n```")
        assertEquals(listOf(64_000L, 750_000L), flags.map { it.atMs })
        assertEquals("nudity", flags[0].what)
        assertEquals("gore", flags[1].what)
        assertEquals(2, flags[1].severity)
        assertEquals(emptyList(), Superclean.readFlags("Nothing to report."))
        assertEquals(listOf(Superclean.Mute(3, listOf("frick"), false), Superclean.Mute(4, emptyList(), true)),
            Superclean.readMutes("{\"mute\":[{\"line\":3,\"words\":[\"frick\",\" \"]},{\"line\":4,\"whole\":true}]}"))
        assertEquals(3_723_500L, Superclean.time("1:02:03.5"))
        assertEquals("1:02:03", Superclean.label(3_723_900L))
        assertEquals(Category.SCENE, Category.named("GORE")) // what Superclean scenes were called before
    }

    @Test fun flaggedFramesBecomeScenesThatAreAlwaysTakenOut() {
        val flags = listOf(Superclean.Flag(10_000, "nudity", 3), Superclean.Flag(12_000, "nudity", 2),
            Superclean.Flag(40_000, "gore", 3), Superclean.Flag(60_000, "kissing", 1), Superclean.Flag(80_000, "guide", 2))
        val scenes = Superclean.scenes(flags, 2000, family)
        // Kissing was not chosen, so it stays; the Parents Guide moment goes.
        assertEquals(listOf(8_000L, 38_000L, 78_000L), scenes.map { it.startMs })
        assertEquals(14_500L, scenes[0].endMs)
        assertTrue(scenes.all { it.category == Category.SCENE && it.action == Action.SKIP && it.source == Tag.SOURCE_CLAUDE })
        // Cut out whatever the everyday filters are set to.
        val off = FilterSettings(language = Strictness.OFF, nudity = Strictness.OFF, nudityAction = Action.BLUR)
        assertEquals(3, FilterEngine(scenes, off).activeTags.count { it.action == Action.SKIP })
        val blurred = Superclean.scenes(flags, 2000, family.copy(cut = false))
        assertTrue(FilterEngine(blurred, off).activeTags.all { it.action == Action.BLUR })
    }

    @Test fun wordsAndLinesClaudeFindsAreMuted() {
        val cues = listOf(Cue(0, 4000, "Oh frick, the car is gone"), Cue(5000, 7000, "You absolute dingbat"), Cue(8000, 9500, "Let's get wasted"))
        val tags = Superclean.muteTags(listOf(cues[0] to Superclean.Mute(1, listOf("frick"), false),
            cues[1] to Superclean.Mute(2, listOf("absolute dingbat"), false), cues[2] to Superclean.Mute(3, emptyList(), true)),
            FilterSettings(language = Strictness.OFF))
        assertEquals(3, tags.size)
        assertTrue(tags[0].endMs - tags[0].startMs < 4000) // just around the word, not the whole line
        assertEquals(8000L to 9500L, tags[2].startMs to tags[2].endMs) // a whole line
        assertTrue(tags.all { it.source == Tag.SOURCE_CLAUDE && it.action == Action.MUTE && it.category == Category.SCENE })
        // A word that cannot be found again in its line mutes the line.
        val whole = Superclean.muteTags(listOf(cues[1] to Superclean.Mute(2, listOf("zzz"), false)), FilterSettings())
        assertEquals(5000L to 7000L, whole.single().startMs to whole.single().endMs)
        assertEquals(1, FilterEngine(tags, FilterSettings(language = Strictness.OFF)).activeTags.count { it.startMs == 8000L })
    }

    @Test fun wishesAndPromptsCarryWhatTheFamilyChose() {
        val wishes = Superclean.Wishes(setOf("passionate", "profanity", "violence_talk"),
            listOf("Sex & Nudity: A couple kiss in bed; implied sex"), cut = false)
        assertEquals(wishes, Superclean.Wishes.fromJson(wishes.toJson()))
        assertEquals(Superclean.Wishes(Superclean.DEFAULT), Superclean.Wishes.fromJson("not json"))
        val pictures = Superclean.pictureSystem(wishes)
        assertTrue(pictures.contains("passionate: Passionate kissing"))
        assertTrue(pictures.contains("A couple kiss in bed"))
        assertFalse(pictures.contains("Gore"))
        val words = Superclean.wordsSystem(wishes)
        assertTrue(words.contains("profanity: Profanity"), words)
        assertTrue(words.contains("muted whole:\n- violence_talk"), words)
        assertTrue(words.contains("Parents Guide") && words.contains("A couple kiss in bed"), words)
        assertTrue(Superclean.pictureSystem(Superclean.Wishes(emptySet(), listOf("x: A fight"))).let { it.contains("A fight") && !it.contains("chose to take out:") })
        assertFalse(Superclean.wordsSystem(Superclean.Wishes(setOf("violence_talk"))).contains("on its own"))
        // Every choice belongs to a group, and the ready-made sets name real choices.
        assertTrue(Superclean.CHOICES.all { it.group in Superclean.GROUPS && (it.pictures || it.words || it.talk) })
        assertTrue(Superclean.PRESETS.all { (_, ids) -> ids.all { Superclean.choice(it) != null } })
        assertEquals(Superclean.CHOICES.size, Superclean.CHOICES.map { it.id }.toSet().size)
    }

    @Test fun reviewTurnsWhatWasFoundIntoEditsAndBack() {
        val plan = CleanPlan(60_000, keep = listOf(0L..20_000L, 30_000L..60_000L), mute = listOf(1_000L..2_000L), blur = listOf(40_000L..41_500L))
        val found = listOf(
            Removal(1_000, 2_000, Removal.Kind.WORD, "darn", "oh darn it", "captions"),
            Removal(21_000, 22_000, Removal.Kind.SCENE, "Severe gore, as it happens", "a shot", "Claude"),
            Removal(23_000, 24_000, Removal.Kind.SCENE, "From the Parents Guide", "the fall", "Claude"),
            Removal(40_000, 41_500, Removal.Kind.SCENE, "Nudity", "", "the nudity detector"))
        val edits = Review.edits(plan, found)
        assertEquals(listOf(Edit.Act.MUTE, Edit.Act.CUT, Edit.Act.BLUR), edits.map { it.action })
        assertEquals("darn", edits[0].what)
        assertEquals("Severe gore, as it happens and From the Parents Guide", edits[1].what)
        assertEquals("a shot; the fall", edits[1].detail)
        assertEquals(20_000L to 30_000L, edits[1].startMs to edits[1].endMs)
        // Left as they are, the edits give back the same plan.
        assertEquals(plan, Review.plan(60_000, edits))
        // The viewer widens the blur, turns the cut into a blur, and adds a cut of their own.
        val blur = Review.moveEnd(Review.moveStart(edits[2], 39_000), 43_000, 60_000)
        val wasCut = edits[1].copy(action = Edit.Act.BLUR)
        val mine = Review.added(edits, 50_000, 60_000, Edit.Act.CUT)
        assertEquals("Added by you", mine.what)
        assertTrue(mine.checked)
        val after = Review.plan(60_000, listOf(edits[0], wasCut, blur, mine))
        assertEquals(listOf(0L..50_000L, 53_000L..60_000L), after.keep)
        assertEquals(listOf(20_000L..30_000L, 39_000L..43_000L), after.blur)
        // Edges are kept inside the film and apart.
        assertEquals(41_300L, Review.moveStart(edits[2], 99_000).startMs)
        assertEquals(60_000L, Review.moveEnd(edits[2], 99_000, 60_000).endMs)
        assertEquals(58_500L to 60_000L, Review.shift(edits[2], 30_000, 60_000).let { it.startMs to it.endMs })
        // Saved and read back.
        assertEquals(listOf(edits[0], wasCut, blur, mine), Review.fromJson(Review.toJson(listOf(edits[0], wasCut, blur, mine))))
        val removed = Review.removed(after, listOf(edits[0], wasCut, blur, mine))
        assertEquals(listOf("darn" to RemovedItem.Done.MUTED, "Severe gore, as it happens and From the Parents Guide" to RemovedItem.Done.BLURRED,
            "Nudity" to RemovedItem.Done.BLURRED, "Added by you" to RemovedItem.Done.CUT), removed.map { it.what to it.done })
    }

    @Test fun theUsualIsOnlyTheWorstAndBlurred() {
        assertEquals(setOf("profanity", "blasphemy", "slurs", "sex", "nudity", "gore"), Superclean.DEFAULT)
        assertFalse(Superclean.Wishes(Superclean.DEFAULT).cut)
        assertFalse(Superclean.Wishes.fromJson("{\"remove\":[\"gore\"]}").cut)
        assertTrue(Superclean.Wishes.fromJson("{\"remove\":[\"gore\"],\"cut\":true}").cut)
        assertEquals(listOf("profanity", "blasphemy", "slurs", "sexual_talk", "crude", "childish"), Superclean.LANGUAGE.map { it.id })
        // With the usual choices, Claude is told to leave in fights, blood afterwards and low-cut tops.
        val usual = Superclean.pictureSystem(Superclean.Wishes(Superclean.DEFAULT))
        assertTrue(usual.contains("Do not report fighting"), usual)
        assertTrue(usual.contains("blood on people") && usual.contains("cleavage"), usual)
        // Chosen, they are no longer left in.
        val broad = Superclean.pictureSystem(Superclean.Wishes(Superclean.DEFAULT + "immodesty" + "graphic_violence"))
        assertFalse(broad.contains("cleavage, low-cut, short or tight clothing"), broad)
        assertFalse(broad.contains("blood on people"), broad)
        assertTrue(Superclean.pictureSystem(Superclean.Wishes(Superclean.DEFAULT), close = true).contains("half a second apart"))
    }

    @Test fun theCloserLookKeepsOnlyTheMoment() {
        val wishes = Superclean.Wishes(Superclean.DEFAULT)
        val first = listOf(Superclean.Flag(40_000, "gore", 3), Superclean.Flag(42_000, "gore", 3),
            Superclean.Flag(90_000, "kissing", 1), Superclean.Flag(200_000, "nudity", 2))
        // Kissing was not chosen; the two gore frames touch and become one place to look again.
        assertEquals(listOf(38_000L..44_000L, 198_000L..202_000L), Superclean.stretches(first, 2000, wishes))
        val times = Superclean.closeTimes(38_000L..44_000L, 3_600_000)
        assertEquals(13, times.size)
        assertEquals(listOf(38_000L, 38_500L), times.take(2))
        // A long stretch: only its ends, and its middle is kept out as first found.
        val long = 100_000L..160_000L
        assertEquals(34, Superclean.closeTimes(long, 3_600_000).size)
        assertEquals(108_000L..152_000L, Superclean.middle(long))
        assertEquals(null, Superclean.middle(38_000L..44_000L))
        // The closer look saw the shot in two frames, and nothing at all where the nudity seemed to be.
        val close = listOf(Superclean.Flag(41_000, "gore", 3), Superclean.Flag(41_500, "gore", 3))
        val tags = Superclean.closeScenes(close, wishes)
        assertEquals(listOf(Tag(40_500, 42_000, Category.SCENE, Action.BLUR, 3, Tag.SOURCE_CLAUDE)), tags)
        val withWhole = Superclean.closeScenes(close, wishes, listOf(108_000L..152_000L))
        assertEquals(2, withWhole.size)
        assertEquals("0:00:41.5", Superclean.label(41_500, tenths = true))
        assertEquals(41_500L, Superclean.time("0:00:41.5"))
    }

    @Test fun readsAParentsGuide() {
        val answer = "I'll look up the guide {IMDb}.\nI found it.\n{\"title\":\"Up\",\"year\":\"2009\",\"source\":\"IMDb\",\"sections\":[" +
            "{\"name\":\"Sex & Nudity\",\"severity\":\"None\",\"items\":[]}," +
            "{\"name\":\"Violence & Gore\",\"severity\":\"Mild\",\"items\":[\"A man hits another with a cane.\",\"  \"]}]}"
        val guide = Superclean.readGuide(answer)
        assertEquals("Up", guide.title)
        assertEquals("2009", guide.year)
        assertEquals(listOf("Sex & Nudity", "Violence & Gore"), guide.sections.map { it.name })
        assertEquals(listOf("A man hits another with a cane."), guide.sections[1].items)
        assertFalse(guide.isEmpty)
        assertTrue(Superclean.readGuide("{\"title\":\"\",\"sections\":[]}").isEmpty)
        assertTrue(Superclean.sectionWanted("Violence & Gore", setOf("gore")))
        assertFalse(Superclean.sectionWanted("Alcohol, Drugs & Smoking", setOf("gore")))
        assertTrue(Superclean.sectionWanted("Frightening & Intense Scenes", setOf("scary")))
    }

    /** A pretend Anthropic: answers each request in turn with [replies], and keeps what it was sent. */
    private fun anthropic(vararg replies: String): Pair<Int, java.util.concurrent.CopyOnWriteArrayList<String>> {
        val server = java.net.ServerSocket(0)
        val heard = java.util.concurrent.CopyOnWriteArrayList<String>()
        Thread {
            server.use {
                for (reply in replies) server.accept().use { s ->
                    val input = java.io.BufferedInputStream(s.getInputStream())
                    val head = StringBuilder()
                    while (!head.endsWith("\r\n\r\n")) { val b = input.read(); if (b < 0) break; head.append(b.toChar()) }
                    val length = Regex("(?i)content-length: *(\\d+)").find(head)?.groupValues?.get(1)?.toInt() ?: 0
                    heard += head.toString() + String(input.readNBytes(length))
                    val bytes = reply.toByteArray()
                    s.getOutputStream().write(("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${bytes.size}\r\n" +
                        "Connection: close\r\n\r\n").toByteArray() + bytes)
                }
            }
        }.start()
        return server.localPort to heard
    }

    @Test fun asksClaudeWithTheKeyAndPictures() {
        val (port, heard) = anthropic("""{"id":"msg_1","type":"message","role":"assistant","content":[{"type":"text","text":"{\"flagged\":[]}"}],"stop_reason":"end_turn"}""")
        val api = ClaudeApi("sk-test", ClaudeApi.HAIKU, "http://127.0.0.1:$port")
        val answer = api.ask("Be careful \"here\"", listOf(ClaudeApi.Part.Jpeg(byteArrayOf(1, 2, 3)), ClaudeApi.Part.Text("Say\nit")))
        assertEquals("{\"flagged\":[]}", answer)
        val request = heard.single()
        assertTrue(request.contains("x-api-key: sk-test"), request)
        assertTrue(request.contains("anthropic-version: 2023-06-01"))
        val body = com.safewatch.core.tv.MiniJson.parse(request.substringAfter("\r\n\r\n")) as Map<*, *>
        assertEquals("claude-haiku-5-5", body["model"])
        assertEquals("Be careful \"here\"", body["system"])
        assertFalse(body.containsKey("tools"))
        val content = ((body["messages"] as List<*>)[0] as Map<*, *>)["content"] as List<*>
        assertEquals("AQID", ((content[0] as Map<*, *>)["source"] as Map<*, *>)["data"])
        assertEquals("Say\nit", (content[1] as Map<*, *>)["text"])
    }

    @Test fun searchesTheWebAndCarriesOnAfterAPause() {
        val paused = """{"content":[{"type":"text","text":"Looking it up. "},{"type":"server_tool_use","id":"srvtoolu_1","name":"web_search",""" +
            """"input":{"query":"Up 2009 parents guide"}},{"type":"web_search_tool_result","tool_use_id":"srvtoolu_1","content":[{"type":"web_search_result",""" +
            """"url":"https://www.imdb.com/title/tt1049413/parentalguide/","title":"Parents guide","encrypted_content":"abc","page_age":null}]}],"stop_reason":"pause_turn"}"""
        val done = """{"content":[{"type":"text","text":"{\"title\":\"Up\",\"sections\":[]}"}],"stop_reason":"end_turn"}"""
        val (port, heard) = anthropic(paused, done)
        val answer = ClaudeApi("sk-test", ClaudeApi.SONNET, "http://127.0.0.1:$port").ask(Superclean.guideSystem(),
            listOf(ClaudeApi.Part.Text(Superclean.guideAsk("Up", ""))), tools = Superclean.GUIDE_TOOLS)
        assertEquals("Up", Superclean.readGuide(answer).title)
        assertEquals(2, heard.size)
        val first = com.safewatch.core.tv.MiniJson.parse(heard[0].substringAfter("\r\n\r\n")) as Map<*, *>
        assertEquals(listOf("web_search", "web_fetch"), (first["tools"] as List<*>).map { (it as Map<*, *>)["name"] })
        val second = com.safewatch.core.tv.MiniJson.parse(heard[1].substringAfter("\r\n\r\n")) as Map<*, *>
        val messages = second["messages"] as List<*>
        assertEquals(listOf("user", "assistant"), messages.map { (it as Map<*, *>)["role"] })
        val sentBack = (messages[1] as Map<*, *>)["content"] as List<*>
        assertEquals("srvtoolu_1", (sentBack[1] as Map<*, *>)["id"])
        assertEquals(null, ((((sentBack[2] as Map<*, *>)["content"] as List<*>)[0]) as Map<*, *>)["page_age"])
    }
}

class CastTest {
    @Test fun followsTheTvMutingAndJumping() {
        val f = com.safewatch.core.tv.CastFollower(mute = listOf(10_000L..11_000L), skip = listOf(30_000L..40_000L), leadMs = 500)
        assertEquals(emptyList(), f.at(5_000))
        assertEquals(listOf<com.safewatch.core.tv.CastFollower.Command>(com.safewatch.core.tv.CastFollower.Command.Mute(true)), f.at(9_600))
        assertEquals(emptyList(), f.at(10_500))
        assertEquals(listOf<com.safewatch.core.tv.CastFollower.Command>(com.safewatch.core.tv.CastFollower.Command.Mute(false)), f.at(11_300))
        val jump = f.at(30_100)
        assertEquals(listOf(com.safewatch.core.tv.CastFollower.Command.Mute(true), com.safewatch.core.tv.CastFollower.Command.Seek(40_000)), jump)
        assertEquals(emptyList(), f.at(30_900)) // the TV has not caught up yet: no second jump
        assertEquals(listOf<com.safewatch.core.tv.CastFollower.Command>(com.safewatch.core.tv.CastFollower.Command.Mute(false)), f.at(40_200))
    }

    @Test fun readsSmartTvControlsAndClock() {
        val xml = """<root><URLBase>http://192.168.1.9:9197/</URLBase><device><friendlyName>Living room</friendlyName><serviceList>
            <service><serviceType>urn:schemas-upnp-org:service:RenderingControl:1</serviceType><controlURL>/rc</controlURL></service>
            <service><serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType><controlURL>/av</controlURL></service>
            </serviceList></device></root>"""
        val tv = com.safewatch.core.tv.Dlna.fromDescription(xml, "http://192.168.1.9:9197/desc.xml")!!
        assertEquals("http://192.168.1.9:9197/av", tv.controlUrl)
        assertEquals("http://192.168.1.9:9197/rc", tv.renderingUrl)
        assertEquals(3_723_500L, com.safewatch.core.tv.Dlna.clock("1:02:03.5"))
        assertEquals(null, com.safewatch.core.tv.Dlna.clock("NOT_IMPLEMENTED"))
        assertEquals("1:02:03", com.safewatch.core.tv.Dlna.clock(3_723_900L))
    }

    @Test fun passesAStreamThroughThePhone() {
        // A pretend website that only serves its video with the right header.
        val site = java.net.ServerSocket(0)
        Thread {
            site.use {
                repeat(3) {
                    site.accept().use { s ->
                        val input = s.getInputStream().bufferedReader()
                        val lines = generateSequence { input.readLine() }.takeWhile { it.isNotEmpty() }.toList()
                        val path = lines[0].split(' ')[1]
                        val allowed = lines.any { it.equals("X-Token: ok", true) }
                        val (type, body) = when {
                            !allowed -> "text/plain" to "no"
                            path.endsWith(".m3u8") -> "application/vnd.apple.mpegurl" to "#EXTM3U\n#EXT-X-KEY:METHOD=NONE,URI=\"k.bin\"\nseg1.ts\nhttp://other.example/seg2.ts\n"
                            else -> "video/mp2t" to "PIECE"
                        }
                        val code = if (allowed) "200 OK" else "403 Forbidden"
                        s.getOutputStream().write("HTTP/1.1 $code\r\nContent-Type: $type\r\nContent-Length: ${body.length}\r\nConnection: close\r\n\r\n$body".toByteArray())
                    }
                }
            }
        }.start()
        val proxy = com.safewatch.core.tv.StreamProxy { mapOf("X-Token" to "ok") }.start(java.net.InetAddress.getLoopbackAddress())
        try {
            val list = java.net.URL(proxy.url("127.0.0.1", "http://127.0.0.1:${site.localPort}/v/index.m3u8")).readText()
            val lines = list.lines().filter { it.isNotBlank() }
            assertTrue(lines[2].startsWith("http://127.0.0.1:${proxy.port}/"), list)
            assertTrue(lines[1].contains("URI=\"http://127.0.0.1:${proxy.port}/"), list)
            assertEquals("PIECE", java.net.URL(lines[2]).readText())
            assertTrue(lines[3].startsWith("http://127.0.0.1:${proxy.port}/"), list) // other sites' pieces too
        } finally {
            proxy.stop()
        }
    }
}

class SiteBlockTest {
    @Test fun blocksSitesAndEverythingUnderThem() {
        val block = SiteBlock(setOf("badsite.example"))
        assertEquals("adult", block.reason("www.badsite.example"))
        assertEquals("adult", block.reason("cdn.video.badsite.example"))
        assertEquals("adult", block.reason("pornhub.com"))
        assertEquals("social", block.reason("mobile.twitter.com"))
        assertEquals("social", block.reason("x.com"))
        assertEquals("social", block.reason("old.reddit.com"))
        assertEquals("social", block.reason("www.instagram.com"))
        assertEquals(null, block.reason("en.wikipedia.org"))
        assertEquals(null, block.reason("example"))
        assertEquals(null, block.reason("box.com")) // not x.com
        assertEquals(null, SiteBlock(emptySet(), blockSocial = false).reason("twitter.com"))
        assertEquals(null, SiteBlock(setOf("badsite.example"), blockAdult = false).reason("badsite.example"))
    }
}

class RemovalListTest {
    // A 60-second video: 10 s to 20 s cut out, a word muted at 30 s, a scene blurred from 40 s to 45 s.
    private val plan = CleanPlan(60_000, keep = listOf(0L..10_000L, 20_000L..60_000L), mute = listOf(29_800L..31_000L), blur = listOf(40_000L..45_000L))

    @Test fun timesAreGivenOnTheCleanCopy() {
        assertEquals(5_000, RemovalList.copyTime(plan, 5_000))
        assertEquals(10_000, RemovalList.copyTime(plan, 15_000)) // inside the cut: where the copy jumps over it
        assertEquals(20_000, RemovalList.copyTime(plan, 30_000))
    }

    @Test fun onlyWhatWasTakenOutIsListedAndOneSceneIsOneEntry() {
        val found = listOf(
            // Claude saw the same scene in three frames, two seconds apart.
            Removal(10_000, 14_500, Removal.Kind.SCENE, "Nudity", "couple undressing", "Claude"),
            Removal(12_000, 16_500, Removal.Kind.SCENE, "Nudity", "couple undressing", "Claude"),
            Removal(14_000, 18_500, Removal.Kind.SCENE, "Nudity", "couple in bed", "Claude"),
            // The same word, found in the captions and by Claude.
            Removal(29_800, 31_000, Removal.Kind.WORD, "shit", "oh shit", "captions"),
            Removal(29_800, 31_000, Removal.Kind.WORD, "Shit", "oh shit", "Claude"),
            Removal(40_500, 44_000, Removal.Kind.SCENE, "Kissing", "", "Claude"),
            // Found, but the viewer's settings left it in.
            Removal(50_000, 51_000, Removal.Kind.WORD, "damn", "damn it", "captions"),
        )
        val items = RemovalList.build(plan, found)
        assertEquals(3, items.size)
        val (scene, word, blurred) = items
        assertEquals(RemovedItem.Done.CUT, scene.done)
        assertEquals(10_000, scene.atMs)
        assertEquals(10_000, scene.lengthMs)
        assertEquals("couple undressing; couple in bed", scene.detail)
        assertEquals(RemovedItem.Done.MUTED, word.done)
        assertEquals(19_800, word.atMs) // where the muting starts, on the copy
        assertEquals("captions and Claude", word.source)
        assertEquals(RemovedItem.Done.BLURRED, blurred.done)
        assertEquals("1 scene cut · 1 blurred · 1 word muted", RemovalList.count(items))
        assertEquals(items, RemovalList.fromJson(RemovalList.toJson(items)))
    }

    @Test fun claudesNoteOnEachSceneIsRead() {
        val flags = Superclean.readFlags("{\"flagged\":[{\"time\":\"0:01:02\",\"what\":\"kiss\",\"severity\":2,\"note\":\"two people kissing\"}]}")
        assertEquals("two people kissing", flags.single().note)
        assertEquals(62_000, flags.single().atMs)
    }
}

class HlsLocalTest {
    private val master = """
        #EXTM3U
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Español",LANGUAGE="es",DEFAULT=YES,URI="audio/es.m3u8"
        #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="English",LANGUAGE="en",URI="audio/en.m3u8"
        #EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",NAME="English",LANGUAGE="en",URI="subs/en.m3u8"
        #EXT-X-STREAM-INF:BANDWIDTH=14000000,RESOLUTION=3840x2160,CODECS="hvc1.2.4.L153,mp4a.40.2",AUDIO="aud"
        v2160.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud",SUBTITLES="subs"
        v1080.m3u8
        #EXT-X-STREAM-INF:BANDWIDTH=1200000,RESOLUTION=854x480,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"
        v480.m3u8
    """.trimIndent()

    @Test fun picksTheBestPictureUpTo1080pAndEnglishSound() {
        val pick = HlsLocal.pick(master)!!
        assertEquals("v1080.m3u8", pick.video)
        assertEquals("audio/en.m3u8", pick.audio)
    }

    @Test fun theSavedMasterOffersOnlyWhatWasSaved() {
        val local = HlsLocal.localMaster(HlsLocal.pick(master)!!, "video.m3u8", "sound.m3u8")
        assertTrue(local.contains("URI=\"sound.m3u8\""))
        assertTrue(local.contains("GROUP-ID=\"eden-sound\""))
        assertTrue(local.contains("CODECS=\"avc1.640028,mp4a.40.2\""))
        assertTrue(local.contains("AUDIO=\"eden-sound\""))
        assertTrue(!local.contains("SUBTITLES"))
        assertTrue(local.trimEnd().endsWith("video.m3u8"))
        val noSound = HlsLocal.localMaster(HlsLocal.pick(master)!!, "video.m3u8", null)
        assertTrue(!noSound.contains("AUDIO="))
    }

    @Test fun piecesAreNamedInOrderAndTheEndIsMarked() {
        val media = """
            #EXTM3U
            #EXT-X-VERSION:3
            #EXT-X-TARGETDURATION:6
            #EXTINF:6.0,
            https://cdn.example.com/seg-1.ts?token=abc
            #EXTINF:6.0,
            seg-2.jpg
            #EXTINF:3.5,
            seg-3.ts
        """.trimIndent()
        val local = HlsLocal.localize(media, "v")
        assertEquals(listOf("v00000.ts", "v00001.ts", "v00002.ts"), local.pieces.map { it.name })
        assertEquals("https://cdn.example.com/seg-1.ts?token=abc", local.pieces[0].uri)
        assertTrue(local.playlist.contains("\nv00001.ts\n"))
        assertTrue(local.playlist.trimEnd().endsWith("#EXT-X-ENDLIST"))
    }

    @Test fun byteRangesAndInitPiecesBecomePiecesOfTheirOwn() {
        val media = """
            #EXTM3U
            #EXT-X-MAP:URI="main.mp4",BYTERANGE="800@0"
            #EXTINF:4,
            #EXT-X-BYTERANGE:1000@800
            main.mp4
            #EXTINF:4,
            #EXT-X-BYTERANGE:1200
            main.mp4
            #EXT-X-ENDLIST
        """.trimIndent()
        val local = HlsLocal.localize(media, "a")
        assertEquals(HlsLocal.Piece("ainit0.mp4", "main.mp4", 0, 800), local.pieces[0])
        assertEquals(HlsLocal.Piece("a00001.mp4", "main.mp4", 800, 1000), local.pieces[1])
        assertEquals(HlsLocal.Piece("a00002.mp4", "main.mp4", 1800, 1200), local.pieces[2])
        assertTrue(!local.playlist.contains("BYTERANGE"))
        assertTrue(local.playlist.contains("#EXT-X-MAP:URI=\"ainit0.mp4\""))
        assertEquals(1, Regex("#EXT-X-ENDLIST").findAll(local.playlist).count())
    }
}
