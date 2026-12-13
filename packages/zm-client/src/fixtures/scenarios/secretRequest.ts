import { askRow, baseAnswers, decisionList, type ZmFixtureScenario } from "../scenario.ts";

const FINGERPRINT = "M4XQ7RTB2KZJ9WCFD6PNHL3VYE";

// A secret card (`secretDrop.ts`): its yes hands the value to one machine, sealed to its key.
export const secretRequest: ZmFixtureScenario = {
  name: "secret-request",
  about: "An agent needs a secret handed to the machine that runs its job.",
  machines: [
    {
      machine: "ivos-mac",
      person: "ivo",
      answers: {
        ...baseAnswers(),
        "zm.decisions": decisionList([
          askRow({
            project: "sengi",
            topic: "secret:stripe-live-key",
            question: "Hand the Stripe payments code to the web box so checkout can go live?",
            context:
              "Checkout is built and tested with fake payments. It needs the live code from your Stripe page.",
            choices: [
              { key: "a", label: "Send it" },
              { key: "b", label: "Not yet" },
            ],
            recommend: "a",
            why: "Customers cannot pay until it is in.",
            work_title: "Turn on live checkout",
            cardAction: {
              kind: "secret",
              on: "a",
              machine: "sengi-web",
              label: "stripe-live-key",
              job: "the checkout deploy",
            },
          }),
        ]),
        "zm.secretKey": {
          keys: [
            {
              project: "sengi",
              machine: "sengi-web",
              fingerprint: FINGERPRINT,
              state: "active",
              pin: "new",
            },
          ],
        },
        "zm.secretSend": {
          _tag: "sent",
          drop: {
            id: "01M7ZFIXTURESECRETDROP0001",
            project: "sengi",
            label: "stripe-live-key",
            to: "machine:sengi-web",
            fingerprint: FINGERPRINT,
            expires: "2026-11-20T12:00:00Z",
          },
        },
      },
    },
  ],
};
