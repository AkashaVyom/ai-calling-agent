# Test checklist

Use made-up names, numbers and orders. "Tested" means it passed in automatic tests with a pretend voice service. Items marked **You** need a real LiveKit and Gemini account.

| # | What to do | What should happen | Status |
| --- | --- | --- | --- |
| 1 | Log in as platform and add a shop | You get a login to share. The admin must choose a new password | Tested |
| 2 | In the new shop, open Products and Calls | Nothing from the demo shop appears | Tested |
| 3 | Two staff online, customer calls, one accepts | Both screens ring. One gets the call, the other stops | Tested |
| 4 | Talk both ways, mute, end | Voice works both ways | **You** |
| 5 | Refresh the staff page during a call | "Go back to the call" appears and works | Tested, voice: **You** |
| 6 | Refresh the customer page during a call | The call comes back | Tested, voice: **You** |
| 7 | Close the customer page while it rings | Staff stop ringing | Tested |
| 8 | Everyone declines, or nobody answers | "Connecting you to an AI assistant", then the AI speaks | Tested, voice: **You** |
| 9 | First AI call after a long quiet time | It may take 10 to 20 extra seconds, then the AI speaks | **You** |
| 10 | Ask in Telugu: "సోఫా ధర ఎంత?" | Rs 42,000, in Telugu | **You** |
| 11 | Ask in Hindi: "कुर्सी की कीमत क्या है?" | Rs 8,900, in Hindi | **You** |
| 12 | Ask in English: "Do you deliver?" | Yes, within the city | **You** |
| 13 | Ask for something not sold, or a discount | The AI does not make anything up and offers to take a message | **You** |
| 14 | Order 2 sofas, then change to 3 | One request with 3, marked not confirmed | Saving tested, voice: **You** |
| 15 | Leave a message with the AI | It appears in Requests | Saving tested, voice: **You** |
| 16 | Say goodbye | The AI says goodbye and the call ends | Tested, voice: **You** |
| 17 | Stop the agent, then call | The message form opens within 30 seconds | Tested |
| 18 | Block a staff member during a call | They are signed out at once and the call ends | Tested |
| 19 | Restart the server during a call | The call goes on | Tested, voice: **You** |
| 20 | Call from a phone on mobile data | Everything works | **You** |
