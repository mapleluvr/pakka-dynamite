# Main Loop Logic.

## Definitions
Construct a sequence of messages:
System - User - [Assistant with Tool Calls] - [Tool Result] - ...

Denote the turn '[Tool Results] - [Assistant with Tool Calls]' and 'User - [Assistant with Tool Calls]' as units of 'assistant step'. By the time agent return a message, we have the information of token counts(assumed to be true, may malformat when using some 3rd party router.), thus we get to know the size of these blocks (of assistant steps). 

## Async Compaction
Whenever a collected sequence of assistant steps is big enough ( > compression limit), asynchronously sends the block with previous blocks as context (N if all exists). Thus we have CompactionBlock:N.  
Agents, while running, can choose preferred messages to discard. Whenever an tool result is generated and ready to send back to the LLM, they are marked with ordinals:  
System - Assistant Step #1 - Assistant Step #2 - ...  
to be specific, [User marked #1] - [Assistant w/ Tool Calls] and [Tool Result marked #2] - [Assistant w/ Tool Calls]  
it never breaks the prefix, so there's no cache failures theoretically.  
A compaction block is ONE user message, also marked #M, different from the original ordinal of raw traces. The form of it remains customizable.
In the real traces, there might be multiple user messages like this:  
System - User - User - User - [Assistant with Tool Calls] - ...
To avoid chaos, we see the 'User - User - User' chain as ONE user message.  
Somehow there's '[Assistant with Tool Calls] - [Assistant with Tool Calls] - [Assistant with Tool Calls]' chain visible in the TUI, the reason of its existence might be stream disconnect or sth. How will the inference provider treat the chain? It depends. Here we treat the chain as ONE assistant message, since discarding them maybe a loss.  
For some actions like 'Tool Results - User - User' chain, they are also seen as ONE User message.
For tool results in a turn, all of the results have the SAME ordinal.

## Reduction
Reducing a message means making the step 'empty', e.g. Tool result message with only a marker as content, leave the prefix of every tool call's params, and assistant messages empty(removing the thinking content & signature). Compression never use the reduced trajectory.  

Reduction can be unnecessary when the task is quite short. Therefore there're only several situations where agent should do reduces:
- Limit approaching, but the size of Compaction Blocks plus protected tail is so big that applying compaction could be ineffective (e.g. Compaction Blocks + Tail > 80% of trigger limit, can adjust). the reduce target can be the Compaction Block in the early context, or the original context unprotected and not compressed. queued messages in the protected tail won't be applied.
- Limit approaching or not, there're truly useless huge tool results, or the results already distilled into files, or thinking traces that is too far and too long.

How to achieve this? Through prompt engineering: Only in the situations, attach the notifications on the flight (on Tool Results / User message), to let model decides the steps to reduce. 

## Pseudo code

''' pseudo code
if (getTokenCountOf(ordinalStart, ordinalEnd) > tokenLimit){
  doAsyncCompress(ordinalStart, ordinalEnd);
}
if (getSessionTokenCount() > minTokenLimit){
  applyCompactionBlocks(availableCompactionBlocks);
  applyReduce(queuedMessages);
}
'''