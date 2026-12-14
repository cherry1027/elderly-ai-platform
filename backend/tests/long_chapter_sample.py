"""Fictional English and Swedish chapter material for local checks only."""

import hashlib
from uuid import uuid4

from tests.m2_harness import SA, SB

FRAGMENTS = {
    "en": (
        "On the first Saturday of June my father put the blue suitcase in the boot. It held two sweaters, a pack of cards and a notebook my aunt had given me.",
        "At the little station we bought bread wrapped in brown paper. Father let me carry the parcel. I kept it on my lap all the way to the lake.",
        "The house had a crooked step, a green door and a bench that caught the afternoon sun. My grandmother left the key beneath a smooth white stone.",
        "Our first supper was eaten before we had found all the forks. We took turns with the good one and laughed whenever someone reached for it.",
        "On Sunday I went down to the jetty in my socks. A pair of swallows dipped so low over the water that I could see their reflection.",
        "A neighbour called Ingrid showed me how to mend the loose handle on our bucket. She asked me to do the last turn of wire myself.",
        "I sat on the doorstep afterwards to see whether the handle would hold. I filled the bucket halfway and carried it past the row of boots without spilling a drop.",
        "When the rain came we opened the notebook on the kitchen table. My brother drew a map of the shore and I wrote the names by each bay.",
        "My brother drew a dark patch where the water grew deep. I left room on the edge of the map for the path we wanted to try when the sun came back.",
        "Grandmother told me to listen for the lid lifting when the kettle boiled. Years later, a kettle in another house could still take me back there.",
        "We walked to the market with a basket that had belonged to my great-aunt. I bought cherries with my own money and gave the first handful to my brother.",
        "Halfway home we stopped beside a low stone wall. We shared the fruit until the basket was light again, and my brother carried it the rest of the way.",
        "One evening father put a lamp on the windowsill. We could see it from the far end of the jetty and walked home slowly to keep it in sight.",
        "On the last morning my aunt let me choose a painted cup from the shelf. It was a little chipped and I wrapped it in a clean tea towel.",
        "We took the long road home. I could see the roof of the house over the trees until the last turning, and then the lake went out of sight.",
        "At school in September I described the jetty in an essay. My teacher asked me to leave the last sentence as it was, beside the little drawing.",
        "I folded the essay into the notebook instead of leaving it in my school bag. It stayed between the map and an empty page I never quite got round to filling.",
        "For my eighteenth birthday I received a letter from Ingrid. Inside was a photograph of the house and a note saying that the bucket still held water.",
        "I returned with my daughter many years later. I showed her the step and the white stone. She chose to sit on the bench and listen.",
        "We walked down to the shore together and she asked me where the lamp had stood. I pointed to the window and we turned to look at it from the jetty.",
        "I still have the painted cup. When we tell this story at the table, I set it in the middle and let the person who remembers most begin.",
    ),
    "sv": (
        "Den första lördagen i juni la pappa den blå resväskan i bagaget. I väskan låg två tröjor, en kortlek och en skrivbok jag fått av min moster.",
        "Vid den lilla stationen köpte vi bröd inslaget i brunt papper. Pappa lät mig bära paketet. Jag hade det i knät ända fram till sjön.",
        "Huset hade ett snett trappsteg, en grön dörr och en bänk där eftermiddagssolen låg på. Mormor lade alltid nyckeln under en slät vit sten.",
        "Vi åt den första middagen innan vi hade hittat alla gafflar. Vi turades om att använda den fina och skrattade varje gång någon sträckte sig efter den.",
        "På söndagen gick jag ner till bryggan i strumplästen. Två svalor flög så nära vattnet att jag såg deras spegling i ytan.",
        "En granne som hette Ingrid visade mig hur man lagade det lösa handtaget på vår hink. Jag fick själv vrida tråden det sista varvet.",
        "Efteråt satte jag mig på trappan för att se om handtaget skulle hålla. Jag fyllde hinken till hälften och bar den förbi stövlarna utan att spilla en droppe.",
        "När regnet kom öppnade vi skrivboken på köksbordet. Min bror ritade en karta över stranden och jag skrev namnen vid varje vik.",
        "Min bror ritade en mörk fläck där vattnet blev djupt. Jag lämnade plats vid kartans kant för den stig vi ville följa när solen kom tillbaka.",
        "Mormor lärde mig att lyssna efter locket när vattnet kokade. Många år senare kunde en vattenkokare i ett annat hus föra mig tillbaka dit.",
        "Vi gick till marknaden med en korg som tillhört min gammelmoster. Jag köpte körsbär för egna pengar och gav min bror den första näven.",
        "På hemvägen stannade vi vid en låg stenmur. Vi delade frukten tills korgen kändes lätt igen, och min bror bar den den sista biten.",
        "En kväll ställde pappa en lampa på fönsterbrädan. Vi såg den längst ute på bryggan och gick hem långsamt för att ha den kvar i sikte.",
        "Sista morgonen fick jag välja en målad kopp från hyllan. Den var lite kantstött och jag lindade in den i en ren kökshandduk.",
        "Vi tog den långa vägen hem. Jag såg hustaket över träden fram till sista svängen och sedan försvann sjön ur sikte.",
        "I skolan i september skrev jag en uppsats om bryggan. Min lärare bad mig låta den sista meningen stå kvar bredvid min lilla teckning.",
        "Jag vek in uppsatsen i skrivboken. Den låg kvar mellan kartan och en tom sida som jag aldrig riktigt hann fylla.",
        "På min artonårsdag fick jag ett brev från Ingrid. Där låg ett foto av huset och en lapp där det stod att hinken fortfarande höll tätt.",
        "Många år senare åkte jag tillbaka med min dotter. Jag visade henne trappsteget och den vita stenen. Hon valde att sitta på bänken och lyssna.",
        "Vi gick ner till stranden tillsammans. Hon frågade var lampan hade stått. Jag pekade på fönstret och vi vände oss om för att se det från bryggan.",
        "Jag har fortfarande kvar den målade koppen. När vi berättar den här historien ställer jag den mitt på bordet och låter den som minns mest börja.",
    ),
}

REFLECTIONS = {
    "en": (
        "In my notebook I tried to put down what I could see and hear. I had no idea what I might remember years later. I only knew that I wanted a few words to come home with me and that the notebook was a place to keep them.",
        "Our days there did not follow a timetable. People finished what they were doing and then came to the table or down to the water. When I recall that summer, I think first of the luxury of having nobody ask me to hurry.",
        "I told that part of the story to my daughter when she was old enough to ask what my family had been like. I wanted her to know the everyday things. Those quiet moments are the ones that bring them closest to me now.",
        "The version I used to tell was much shorter. I remember a little more when I stop and let the next part come to me. In the end it is those small, ordinary things that make the house and the people in it feel near again.",
    ),
    "sv": (
        "I skrivboken försökte jag få ner det jag kunde se och höra. Jag visste inte vad jag skulle minnas många år senare. Jag ville bara ta med mig några ord hem och boken var en plats där de kunde finnas kvar.",
        "Våra dagar följde inget schema. Folk avslutade det de höll på med och kom sedan till bordet eller ner till vattnet. När jag tänker tillbaka är det första jag minns vilken lyx det var att ingen bad mig skynda på.",
        "Jag berättade den delen för min dotter när hon började fråga hur min familj hade varit. Jag ville att hon skulle få höra om vardagen. Det är de där lugna stunderna som för dem närmast mig i dag.",
        "Berättelsen jag brukade dra var mycket kortare. När jag stannar upp och väntar på nästa del minns jag lite till. Till slut är det de små, vardagliga sakerna som får huset och människorna att kännas nära igen.",
    ),
}


def chapter_passages(language: str) -> list[str]:
    reflections = REFLECTIONS[language]
    return [
        f"{paragraph} {reflections[index % len(reflections)]}"
        for index, paragraph in enumerate(FRAGMENTS[language])
    ]


def full_chapter(language: str) -> str:
    return "\n\n".join(chapter_passages(language))


def save_reviewed_passages(client, db, language: str):
    session = SB if language == "sv" else SA
    token = "synthetic-m2-b" if language == "sv" else "synthetic-m2-a"
    headers = {"Authorization": f"Bearer {token}"}
    for index, passage in enumerate(chapter_passages(language)):
        typed = index % 2 == 1
        message = db.call(op="source", language=language, text=passage, typed=typed)["result"]
        assert (message["source_transcript_id"] is None) == typed
        response = client.post(f"/api/v2/story-sessions/{session}/passages",
            headers={**headers, "Idempotency-Key": str(uuid4())}, json={
                "source_message_id": message["id"],
                "source_sha256": hashlib.sha256(passage.encode()).hexdigest(),
                "start_codepoint": 0,
                "end_codepoint": len(passage),
                "excerpt": passage,
            })
        assert response.status_code == 201, response.text
    return db.call(op="draft_from_reviewed", language=language)["result"]
