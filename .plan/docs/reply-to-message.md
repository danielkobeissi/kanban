# Reply to a chat message

Quote-reply, as in ChatGPT, for the native Cline chat panel. The home chat and the task chats both render
`ClineAgentChatPanel`, so one implementation covers both. Terminal agents have no message list and are out of scope.

- Start a reply: hover (or focus) a user or agent message and press Reply, or select part of one message and press
  the Reply button that floats above the selection. Reasoning, tool and status rows can't be replied to.
- Composer: the quote shows above the text box. The X or Escape removes it. It is cleared after a successful send and
  when the panel switches task. A reply still needs text or an image.
- Format (`src/core/quoted-reply.ts`): the quote travels inside the message text, so it survives reloads, session
  resume and chat history without a schema change, and the agent sees exactly what the user saw:

      reply text

      <replying_to role="assistant">
      quoted text
      </replying_to>

  The reply comes first because slash commands must lead the text and a chat is titled after its first line. The tag
  is escaped inside the quote. Quotes are cut at 2,000 characters, since the agent has the original in context.
- Display: sent messages and the history transcript parse the text back into a quote plus the reply.
