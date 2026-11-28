#!/usr/bin/env python3
"""Writes the Distil Labs job files for the local Listen model into distil/listen/.

The task: given one question and answer pair from a site visit conversation, call
report_fact once per fact in the answer, or no_fact. One small call per pair lets a 2B
model do on a laptop what the cloud model does in one large call.
Run: python3 distil/build_listen.py
"""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent / "listen"
KEYS = ["interest", "ownership", "listed_building", "timing", "roof_covering", "meter_cabinet_state", "hot_water", "existing_system", "scaffolding_possible", "heating_type", "distance_to_neighbour_m", "note"]

def fn(name, desc, props, req):
    return {"type": "function", "function": {"name": name, "description": desc, "parameters": {"type": "object", "properties": props, "required": req}}}

tools = [
    fn("report_fact", "Report one fact about the home or the customer's wishes that the answer line states.", {
        "key": {"type": "string", "enum": KEYS, "description": "Which fact this is."},
        "value": {"type": "string", "description": "interest: pv, battery, heat pump or wallbox (one call each). ownership: owner_occupier, owner_only or tenant. listed_building and scaffolding_possible: yes or no. timing: asap, 2-3 months, 4-6 months or 6-12 months. hot_water: tank or instantaneous. distance_to_neighbour_m: the number only. roof_covering, meter_cabinet_state, existing_system, heating_type: the speaker's own words, short. note: one sentence a planner should know."},
        "quote": {"type": "string", "description": "Words copied exactly from the answer line that state this fact. Never from the question line."},
        "hedged": {"type": "boolean", "description": "true when the speaker is guessing or unsure (I think, probably, as far as I know, maybe)."},
    }, ["key", "value", "quote", "hedged"]),
    fn("no_fact", "The answer line states nothing about the home or the project: greetings, small talk, weather, pets, coffee, or a question.", {}, []),
]

task = (
    "You read one exchange from a recorded home visit by a solar, battery and heat pump installer in Germany. The user message has two lines: "
    "'question:' with the line spoken just before (it may be empty) and 'answer:' with the line to analyse. Extract only what the answer line states, using the question line only to understand it. "
    "Call report_fact once for each fact, or no_fact when there is none. Answer with tool calls only, never text. Rules: "
    "1) The quote must be copied exactly from the answer line and must be the words that state the fact. "
    "2) A bare yes or no takes its meaning from the question: 'question: Is it a listed building?' 'answer: No.' is listed_building no with quote 'No'. "
    "3) Wanting solar, a battery, a heat pump or a wallbox is one interest call each. A system that is already installed is existing_system, not interest. "
    "4) ownership: owner_occupier when they own it and live there, owner_only when they own it and someone else lives there, tenant when they rent. "
    "5) timing: asap for now or as soon as possible; otherwise the nearest of 2-3 months, 4-6 months, 6-12 months. Vague wishes with no time are not timing. "
    "6) hot_water: tank for a storage tank or cylinder, instantaneous for flow heaters or a combi boiler without a tank. "
    "7) hedged is true when the speaker signals doubt. "
    "8) Things a planner should know that fit no other key (age of the boiler, planned extension, shading tree, asbestos mentioned, roof renovated in a given year) are a note. "
    "9) Small talk, greetings, weather, pets, drinks, prices of unrelated things, and lines that only ask a question are no_fact. Never invent a fact that the answer line does not state."
)
gen = (
    "Each example is one conversation with exactly one user turn and one assistant turn. The user turn has exactly two lines: 'question: <what the consultant or homeowner said just before, or empty>' and "
    "'answer: <the line to analyse>'. Lines are natural spoken language from German homeowners and installer consultants, as an automatic transcript would show them: fillers, false starts, run-on sentences, "
    "occasional mis-heard words, sometimes a mix of several topics in one line. Homeowners do not use the key names. Vary house age, region, family situation and mood. "
    "The assistant turn is only the tool calls the rules in the task description require, with quotes copied exactly from the answer line."
)

def row(question, answer, calls):
    tc = [{"id": f"call_{i+1}", "type": "function", "function": {"name": n, "arguments": a}} for i, (n, a) in enumerate(calls)]
    return {"messages": [{"role": "user", "content": f"question: {question}\nanswer: {answer}"}, {"role": "assistant", "tool_calls": tc}], "tools": tools}

def f(key, value, quote, hedged=False):
    return ("report_fact", {"key": key, "value": value, "quote": quote, "hedged": hedged})

rows = [
    row("Is it a listed building, or in a conservation area?", "No, nothing like that.", [f("listed_building", "no", "No, nothing like that")]),
    row("So what are you looking for?", "Well we thought solar on the roof and, um, a battery, and my husband wants a wallbox for the new car.", [f("interest", "pv", "solar on the roof"), f("interest", "battery", "a battery"), f("interest", "wallbox", "a wallbox for the new car")]),
    row("Tell me about the roof.", "It was redone a few years ago, I think. Clay tiles, the normal ones.", [f("roof_covering", "clay tiles", "Clay tiles, the normal ones", True), f("note", "The roof was redone a few years ago.", "It was redone a few years ago", True)]),
    row("Coffee?", "Black, please. Lovely garden you have.", [("no_fact", {})]),
    row("Wie machen Sie aktuell Warmwasser?", "Das läuft über so einen Durchlauferhitzer im Bad, einen Speicher haben wir nicht.", [f("hot_water", "instantaneous", "Durchlauferhitzer im Bad")]),
    row("Do you own the house?", "I own it, yes, but my daughter and her family live here, I am over in Potsdam.", [f("ownership", "owner_only", "I own it, yes, but my daughter and her family live here")]),
    row("Anything else on the electrics?", "We already have a small solar thermal thing on the garage from 2009, and the meter box is the old black one with the screw fuses as far as I know.", [f("existing_system", "solar thermal", "small solar thermal thing on the garage"), f("meter_cabinet_state", "old black one with screw fuses", "the meter box is the old black one with the screw fuses", True)]),
    row("", "So when could you start with all this?", [("no_fact", {})]),
]
for r in rows:
    user = r["messages"][0]["content"].split("\nanswer: ")[1]
    for c in r["messages"][1]["tool_calls"]:
        q = c["function"]["arguments"].get("quote")
        assert q is None or q in user, q

OUT.mkdir(exist_ok=True)
(OUT / "job_description.json").write_text(json.dumps({"task_description": task, "synthetic_data_generation_instructions": gen, "tools": tools}, indent=2, ensure_ascii=False))
with open(OUT / "train.jsonl", "w") as fh:
    for r in rows:
        fh.write(json.dumps(r, ensure_ascii=False) + "\n")

kinds = [
    "a bare yes or no (or a short phrase like 'not that I know of') whose meaning comes from the question line",
    "one clear fact stated in a full sentence",
    "two or three different facts in one long run-on line",
    "pure small talk, a greeting, the weather, a pet, a drink, or a line that only asks a question",
    "a hedged statement where the speaker is guessing or unsure",
    "something a planner should know that fits no specific key, so it is a note",
    "a line that mentions a topic (roof, heating, meter) without stating any fact about this home",
    "a system that is already installed, mixed with something the customer wants",
]
topics = ["the roof covering and its age", "the meter cabinet and fuses", "hot water and the current heating system", "who owns the home and who lives there",
          "whether the building is listed", "when the project should happen", "what the customer wants installed", "scaffolding and access around the house",
          "where a heat pump outdoor unit could go and how far the neighbours are", "nothing about the home at all"]
langs = ["in English", "in German", "in English with transcript errors, no punctuation and fillers"]
even = lambda n: [1 / n] * n
weights = [0.14, 0.2, 0.16, 0.16, 0.12, 0.08, 0.08, 0.06]
cfg = f"""base:
  llm_num_parallel_requests: 32
  student_model_name: Qwen3.5-2B
  task: chat-completion
  teacher_model_name: zai.glm-5.3-low-thinking
evaluation:
  llm_as_a_judge_model_name: zai.glm-5.3-low-thinking
synthgen:
  max_tool_calls_per_turn: 4
  mutators:
  - name: kind
    target_distribution: {json.dumps(weights)}
    values: {json.dumps(kinds)}
  - name: topic
    target_distribution: {json.dumps(even(len(topics)))}
    values: {json.dumps(topics)}
  - name: language
    target_distribution: [0.4, 0.3, 0.3]
    values: {json.dumps(langs)}
  test_generation_target: 200
  train_generation_target: 800
  validation_instructions: 'Work out the correct calls yourself from the two lines and the rules before reading the answer. Reject the example if any of these holds: (1) a quote is not an exact copy of words in the answer line; (2) a fact is reported that the answer line does not state, or a stated fact is missing; (3) a value is outside the allowed values for its key; (4) hedged is wrong; (5) no_fact is combined with report_fact; (6) the user turn does not have exactly the two lines; (7) the assistant turn contains text; (8) the lines use the key names or sound written rather than spoken. Otherwise accept.'
trace_processing:
  teacher_model_name: zai.glm-5.3-low-thinking
tuning:
  gradient_accumulation_steps: 4
  learning_rate: 0.0002
  num_train_epochs: 3
  per_device_train_batch_size: 4
  rlvr_llm_as_a_judge_model_name: zai.glm-5.3-low-thinking
  rlvr_reward_metric: llm-judge-reference-free
"""
(OUT / "config.yaml").write_text(cfg)
print(f"Wrote {len(rows)} seed rows and the job files to {OUT}")
