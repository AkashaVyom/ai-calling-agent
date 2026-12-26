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
| 18 | Block a staff member during a call | They are signed out at once. The customer goes to another person or the AI | Tested |
| 19 | Restart the server during a call | The call goes on | Tested, voice: **You** |
| 20 | Order several things in one call | The AI says each price and the total, repeats your name, then gives an order number. One order appears in Requests | Saving tested, voice: **You** |
| 21 | Mark the sofa Out of stock, then ask "సోఫా ఉందా?" | The AI says it is out of stock | **You** |
| 22 | Give a phone number with 9 or 12 digits | The AI asks for a 10-digit number | Saving tested, voice: **You** |
| 23 | Settings, Music: play and choose tunes, then call | Staff and customer hear the chosen tunes. Both stop when the call is answered | Tested, how it sounds: **You** |
| 24 | Products, Add from Excel | Products are shown first, then saved. Bad rows are explained | Tested |
| 25 | Move an order to Delivered | It moves to Finished | Tested |
| 26 | Accept a call as staff, talk, end it, then open the call | Both sides see that it is recorded. **Play recording** has both voices | Tested, real voices: **You** |
| 27 | During a staff call, choose Create order | The customer sees it on their screen. One PDF downloads after the call | Tested |
| 28 | Order by AI, then end the call | The AI mentions the PDF first. One PDF downloads after the call | Tested, voice: **You** |
| 29 | Do test 27 on an iPhone | The phone may ask before saving the PDF | **You** |
| 30 | Call from a phone on mobile data | Everything works | **You** |
| 31 | Settings, Telegram group: add the bot and tap Check | The group gets "Alerts of ... will come here" | Tested without Telegram: **You** |
| 32 | AI order with email: type the address, then the code | "Your email is confirmed". After the call, the email with the PDF arrives | Tested without Brevo: **You** |
| 33 | Staff order with a customer email, after the call ended | The customer gets a message with a link and confirms there | Tested without Brevo: **You** |
| 34 | Product page: open a product's call link and call | Staff and the AI know the product | Tested, voice: **You** |
| 35 | Join a running AI call | The AI says one short goodbye and leaves. You both hear each other | Tested, voice: **You** |
| 36 | Turn on notifications on an Android phone, close Dhwani, stay Online, then call | The phone rings and opens the call | **You** |
| 37 | The same on an iPhone, after Add to Home Screen | The phone shows the notification | **You** |
| 38 | Turn off the internet of the staff phone during a call | Another person rings, then the AI | Tested, voice: **You** |
| 39 | Punch in inside the shop, and from another street | Allowed inside, refused outside | Tested with set positions: **You** |
| 40 | Two people confirm the last piece together | One succeeds, the other sees why not | Tested |
| 41 | Add an offer, then ask the AI for the price | The AI says the same price as the Offers page | Prices tested, voice: **You** |
| 42 | Tell the AI that a sofa leg is broken | The AI says a ticket number. It is in Tickets | Saving tested, voice: **You** |
| 43 | Order 50 pieces | The alert comes at once, during the call | Tested without Telegram: **You** |
| 44 | Requests, Orders as CSV | The file opens in Excel with Telugu names | Tested, Excel: **You** |
| 45 | Products, Photos: add photos from an Android phone and an iPhone | They are added in seconds and stand the right way up | Tested on a computer: **You** |
| 46 | Ask the AI about a product with photos | The photos open on your screen while it talks | Opening tested, voice: **You** |
| 47 | During a staff call, choose Show product | It opens on the customer's screen | Tested |
| 48 | Open the PDF on a phone and tap a product, then the mark | The call page opens, then your number or website | Links tested, phone: **You** |
