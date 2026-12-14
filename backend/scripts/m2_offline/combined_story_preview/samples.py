"""Fictional saved chapters and scripted polishing for the local preview."""

CHAPTERS = {
    "en": (
        ("The house by the lake", (
            "I remember that my father packed the blue suitcase on the first Saturday in June. There were two sweaters in it, a pack of cards and a notebook my aunt had given me. I carried the bread we bought at the station on my lap all the way to the lake.",
            "The house had a crooked step and a green door. Grandmother left the key under a white stone. I used to sit on the bench in the afternoon sun, listening for the kettle in the kitchen.",
            "I thought at the time that the whole summer would feel this long. The suitcase stayed open under my bed for a week because I saw no reason to put anything away.",
        )),
        ("Lessons at the jetty", (
            "One morning I went down to the jetty in my socks. I remember that two swallows flew just above the water. I watched their reflections until they slipped out of sight.",
            "Our neighbour Ingrid showed me how to mend the loose handle on our bucket. She let me turn the wire one last time myself. I carried half a bucket of water past the row of boots, and I did not spill any.",
            "I was proud of the mended bucket. It was not much to look at, but I could carry something useful home in it.",
        )),
        ("The notebook on the table", (
            "When the rain came, my brother opened the notebook on the kitchen table. He drew the shape of the shore. I wrote the names of the bays and left room for a path we wanted to try when the sun came back.",
            "In September I wrote a school essay about the jetty. My teacher asked me to keep the last sentence beside my drawing. I folded the essay into the notebook before I went home.",
            "The map and the essay stayed side by side. I can still find the page where the pencil went through the paper when my brother drew the deepest part of the lake.",
        )),
        ("Going back with my daughter", (
            "Many years later I returned with my daughter. I showed her the crooked step and the white stone. I expected her to ask about the house, but she chose to sit on the bench and listen.",
            "She asked where her grandfather used to put the lamp so he could see us from the house. I pointed to the window. We walked to the far end of the jetty and turned to look back.",
            "I remember that it felt strange to be the one pointing things out. I had once been the child in my socks, trying to stay quiet enough to see the swallows.",
        )),
        ("The painted cup", (
            "On the last morning of that first summer, my aunt let me choose a painted cup from the shelf. It was chipped along the rim. I wrapped it in a clean tea towel and put it in the blue suitcase.",
            "I still have the cup. When we tell the story at the table I put it in the middle, where everyone can see it. My daughter sometimes tells the part about the window before I can get to it.",
            "I do not mind. I used to be the only person at our table who could tell her about that view from the jetty. Now she has her own memory of it.",
        )),
    ),
    "sv": (
        ("Huset vid sjön", (
            "Jag minns att pappa packade den blå resväskan den första lördagen i juni. Där låg två tröjor, en kortlek och en skrivbok jag fått av min moster. Brödet vi köpte på stationen höll jag i knät hela vägen till sjön.",
            "Huset hade ett snett trappsteg och en grön dörr. Mormor lämnade nyckeln under en vit sten. Jag brukade sitta på bänken i eftermiddagssolen och lyssna efter vattenkokaren i köket.",
            "Då trodde jag att hela sommaren skulle kännas så lång. Resväskan stod öppen under sängen i en vecka. Jag tyckte inte att det var någon idé att packa upp.",
        )),
        ("Det jag lärde mig på bryggan", (
            "En morgon gick jag ner till bryggan i strumplästen. Jag minns att två svalor flög tätt över vattnet. Jag såg deras speglingar tills de försvann ur sikte.",
            "Vår granne Ingrid visade mig hur man lagade det lösa handtaget på hinken. Hon lät mig vrida tråden det sista varvet själv. Jag bar en halv hink vatten förbi stövlarna utan att spilla.",
            "Jag var stolt över hinken. Den såg inte mycket ut för världen, men jag kunde bära hem något användbart i den.",
        )),
        ("Skrivboken på köksbordet", (
            "När regnet kom öppnade min bror skrivboken på köksbordet. Han ritade strandlinjen. Jag skrev namnen på vikarna och lämnade plats för en stig vi ville prova när solen kom tillbaka.",
            "I september skrev jag en skoluppsats om bryggan. Läraren bad mig låta den sista meningen stå kvar bredvid min teckning. Jag vek in uppsatsen i skrivboken innan jag gick hem.",
            "Kartan och uppsatsen blev kvar bredvid varandra. Jag kan fortfarande hitta sidan där pennan gick igenom pappret när min bror ritade den djupaste delen av sjön.",
        )),
        ("Tillbaka med min dotter", (
            "Många år senare åkte jag tillbaka med min dotter. Jag visade henne det sneda trappsteget och den vita stenen. Jag trodde att hon skulle fråga om huset, men hon satte sig på bänken och lyssnade.",
            "Hon frågade var hennes morfar brukade ställa lampan så att han kunde se oss från huset. Jag pekade på fönstret. Vi gick ut till bryggans ände och vände oss om.",
            "Jag minns att det kändes ovant att vara den som visade. Jag hade en gång varit barnet i strumplästen som försökte stå stilla för att få se svalorna.",
        )),
        ("Den målade koppen", (
            "Sista morgonen den första sommaren fick jag välja en målad kopp från mosters hylla. Den var kantstött. Jag lindade in den i en ren kökshandduk och la den i den blå resväskan.",
            "Jag har koppen kvar. När vi berättar historien vid bordet ställer jag den i mitten så att alla ser den. Min dotter berättar ibland om fönstret innan jag hinner dit.",
            "Det gör inget. Förr var jag den enda runt vårt bord som kunde berätta för henne hur det såg ut från bryggan. Nu har hon ett eget minne av det.",
        )),
    ),
}

TRANSITIONS = {
    "en": (
        "When I picture the lake, the house comes into view.",
        "The jetty holds a memory of its own.",
        "My notebook brings a different part of the story back to me.",
        "I can see that place another way when I remember my daughter's visit.",
        "There is one small thing from the house I still keep close.",
    ),
    "sv": (
        "När jag tänker på sjön ser jag också huset framför mig.",
        "Bryggan bär på ett eget minne.",
        "Min skrivbok får mig att minnas en annan del av berättelsen.",
        "När jag tänker på besöket med min dotter ser jag platsen med andra ögon.",
        "En liten sak från huset har jag fortfarande nära till hands.",
    ),
}


class ScriptedEditor:
    """Exercise the real composition contract with deterministic example edits."""

    async def structured(self, operation, _instructions, payload, _schema, *, max_output_tokens):
        language = payload["language"]
        if operation == "story_verifier":
            return {
                "language": language,
                "edits": [{"number": item["number"], "preserves_details": True} for item in payload["edits"]],
                "transition_supported": True,
            }
        assert operation == "story_writer"
        phrase = "I remember that " if language == "en" else "Jag minns att "
        edits = []
        for part in payload["passages"]:
            text = part["original"]
            if phrase in text:
                offset = text.index(phrase)
                rest = text[offset + len(phrase):]
                if rest:
                    replacement = text[:offset] + rest[0].upper() + rest[1:]
                    edits.append({"number": part["number"], "replacement": replacement})
        title_index = next((i for i, (title, _) in enumerate(CHAPTERS[language])
                            if title == payload["chapter_title"]), None)
        transition = ""
        if payload["has_previous_chapter"] and title_index is not None:
            transition = TRANSITIONS[language][title_index]
        return {"language": language, "edits": edits, "transition_before": transition}
