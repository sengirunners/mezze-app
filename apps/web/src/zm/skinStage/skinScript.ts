// What a played skin says: UI words it renames, its panel headers, and its finished-turn cheers.

export interface SkinPanel {
  readonly title: string;
  readonly saying: string;
}

export interface SkinScript {
  /** Exact visible text -> the skin's word for it. */
  readonly words: Readonly<Record<string, string>>;
  /** Right panel surfaces by extension id, plus "pull-requests". */
  readonly panels: Readonly<Record<string, SkinPanel>>;
  readonly cheers: ReadonlyArray<string>;
  /** Shown on the play intro under the title. */
  readonly oath: string;
}

const COMPOSER = "Ask anything. @ files, $ skills, / commands";
const EMPTY_THREAD = "Send a message to start the conversation.";

const SKIN_SCRIPTS: Readonly<Record<string, SkinScript>> = {
  commune: {
    words: {
      Code: "Commune",
      "New thread": "New five-year plan",
      Search: "Interrogate",
      Working: "Toiling",
      Settled: "Collectivized",
      Settle: "Seize",
      Usage: "Quotas",
      Settings: "Ministry",
      Decisions: "Rulings",
      Automations: "Tractors",
      Issues: "Grievances",
      Agents: "Comrades",
      "Team chat": "Soviet",
      "Pull requests": "Proposals",
      "Thread completed": "Plan fulfilled!",
      "Approval needed": "The Politburo must approve",
      "Input needed": "The Party seeks your input",
      [COMPOSER]: "Issue a directive, comrade… @ files, $ skills, / commands",
      [EMPTY_THREAD]: "Address the Party congress to begin the plan.",
    },
    panels: {
      "zm-decisions": {
        title: "Politburo Docket",
        saying: "The Central Committee awaits your ruling.",
      },
      "zm-automations": {
        title: "Collective Farm Machinery",
        saying: "The tractors run on schedule, comrade.",
      },
      "zm-issues": { title: "Grievances of the Workers", saying: "Every bug is a class struggle." },
      "pull-requests": {
        title: "Proposals to the Congress",
        saying: "Vote early. Vote unanimously.",
      },
      "zm-agents": { title: "Brigade Roster", saying: "No agent works alone." },
      "zm-team-chat": { title: "Workers' Council", saying: "Speak freely, within reason." },
      "zm-compute": {
        title: "Means of Production",
        saying: "Seized, and running at full capacity.",
      },
      "zm-connections": {
        title: "Fraternal Republics",
        saying: "Solidarity across every machine.",
      },
    },
    cheers: [
      "Quota fulfilled: 112%!",
      "The plan is complete ahead of schedule.",
      "Glory to the agent brigade!",
      "Another tractor for the people.",
      "Hero of Socialist Labor: this turn.",
    ],
    oath: "The means of compilation now belong to you.",
  },
  coop: {
    words: {
      Code: "Co-op",
      "New thread": "New order",
      Search: "Browse the aisles",
      Working: "Tending",
      Settled: "Shelved",
      Settle: "Shelve",
      Usage: "Receipts",
      Settings: "Bylaws",
      Decisions: "Votes",
      Automations: "Deliveries",
      Issues: "Suggestions",
      Agents: "Staff",
      "Team chat": "Break room",
      "Pull requests": "New stock",
      "Thread completed": "Order up!",
      "Approval needed": "Manager approval",
      "Input needed": "Price check",
      [COMPOSER]: "What can we get you today? @ files, $ skills, / commands",
      [EMPTY_THREAD]: "Tell the cashier what you need.",
    },
    panels: {
      "zm-decisions": { title: "Member Vote", saying: "One member, one vote, one merge." },
      "zm-automations": { title: "Delivery Schedule", saying: "Fresh every morning at six." },
      "zm-issues": { title: "Suggestion Box", saying: "We read every card. Eventually." },
      "pull-requests": { title: "New Stock", saying: "Check the dates before you shelve it." },
      "zm-agents": { title: "Staff Room", saying: "Ask anyone in a green apron." },
      "zm-team-chat": { title: "Break Room", saying: "Someone took the oat milk again." },
      "zm-compute": { title: "Pantry", saying: "Bulk bins, always full." },
      "zm-connections": { title: "Partner Farms", saying: "Sourced within fifty miles." },
    },
    cheers: [
      "Order up!",
      "Fresh off the truck.",
      "Dividend earned.",
      "Bagged and ready.",
      "Thanks for shopping local.",
    ],
    oath: "You are now a member-owner. Your dividend is vibes.",
  },
  chicago: {
    words: {
      Code: "Capital",
      "New thread": "Open a position",
      Search: "Due diligence",
      Working: "Trading",
      Settled: "Cleared",
      Settle: "Clear",
      Usage: "P&L",
      Settings: "Terms",
      Decisions: "Trades",
      Automations: "Algos",
      Issues: "Inefficiencies",
      Agents: "Rational actors",
      "Team chat": "The pit",
      "Pull requests": "Positions",
      "Thread completed": "Position closed in profit",
      "Approval needed": "Margin call",
      "Input needed": "Liquidity needed",
      [COMPOSER]: "Place your order… @ files, $ skills, / commands",
      [EMPTY_THREAD]: "Place an order to open the market.",
    },
    panels: {
      "zm-decisions": { title: "The Trading Floor", saying: "Every ruling is a price." },
      "zm-automations": {
        title: "Algorithmic Desk",
        saying: "The bots arbitrage while you sleep.",
      },
      "zm-issues": {
        title: "Market Inefficiencies",
        saying: "Someone will fix it if the price is right.",
      },
      "pull-requests": { title: "Open Positions", saying: "Buy the merge. Sell the revert." },
      "zm-agents": { title: "Rational Actors", saying: "Each one maximizing its own utility." },
      "zm-team-chat": { title: "The Pit", saying: "Shout your bid." },
      "zm-compute": { title: "Capital Stock", saying: "Depreciating at a healthy rate." },
      "zm-connections": { title: "Free Trade Partners", saying: "No tariffs between machines." },
    },
    cheers: [
      "Market closed up 4.2%.",
      "Position closed in profit.",
      "The invisible hand delivers.",
      "Efficient outcome achieved.",
      "Comparative advantage, realized.",
    ],
    oath: "The market has spoken. It said: ship it.",
  },
  desert: {
    words: {
      Code: "Spice",
      "New thread": "New expedition",
      Search: "Scout",
      Working: "Thumping",
      Settled: "Buried in sand",
      Settle: "Bury",
      Usage: "Spice ledger",
      Settings: "Outfitter",
      Decisions: "Claims",
      Automations: "Harvesters",
      Issues: "Sandstorms",
      Agents: "Prospectors",
      "Team chat": "Campfire",
      "Pull requests": "Caravans",
      "Thread completed": "Spice delivered",
      "Approval needed": "Toll at the ridge",
      "Input needed": "Water needed",
      [COMPOSER]: "Speak to the desert… @ files, $ skills, / commands",
      [EMPTY_THREAD]: "Speak, and the desert will answer.",
    },
    panels: {
      "zm-decisions": { title: "Claims Office", saying: "Stake it or lose it to the sand." },
      "zm-automations": {
        title: "Harvester Fleet",
        saying: "The crawlers dig while the worms sleep.",
      },
      "zm-issues": { title: "Sandstorm Warnings", saying: "Something is moving under the dunes." },
      "pull-requests": {
        title: "Caravans at the Gate",
        saying: "Inspect the cargo. Pay no tariff.",
      },
      "zm-agents": { title: "Free Prospectors", saying: "Every one of them armed and unlicensed." },
      "zm-team-chat": {
        title: "The Campfire",
        saying: "Keep your voice down. They hear vibration.",
      },
      "zm-compute": { title: "Spice Reserves", saying: "Privately held. Heavily guarded." },
      "zm-connections": { title: "Trade Routes", saying: "No permits past the ridge line." },
    },
    cheers: [
      "Spice harvested.",
      "The worm passed. The claim holds.",
      "Another load for the caravan.",
      "No tax was paid on this turn.",
      "The dunes approve.",
    ],
    oath: "No king, no tax, no permit. Only spice.",
  },
  presbyterian: {
    words: {
      Code: "Kirk",
      "New thread": "New sermon",
      Search: "Seek",
      Working: "Laboring",
      Settled: "Predestined",
      Settle: "Amen",
      Usage: "Tithes",
      Settings: "Book of Order",
      Decisions: "Docket",
      Automations: "Liturgy",
      Issues: "Confessions",
      Agents: "Deacons",
      "Team chat": "Fellowship",
      "Pull requests": "Overtures",
      "Thread completed": "It is finished",
      "Approval needed": "The elders must rule",
      "Input needed": "Discernment needed",
      [COMPOSER]: "Make your petition… @ files, $ skills, / commands",
      [EMPTY_THREAD]: "Let us begin with a word of prayer.",
    },
    panels: {
      "zm-decisions": { title: "Session Docket", saying: "The elders will now rule." },
      "zm-automations": { title: "Order of Worship", saying: "Every hymn at its appointed hour." },
      "zm-issues": {
        title: "Confessions",
        saying: "We have left undone those things we ought to have done.",
      },
      "pull-requests": {
        title: "Overtures to Presbytery",
        saying: "To be read at the next stated meeting.",
      },
      "zm-agents": { title: "The Deacons", saying: "Serving in quiet, decent order." },
      "zm-team-chat": { title: "Fellowship Hall", saying: "Coffee is in the back." },
      "zm-compute": { title: "Tithes and Offerings", saying: "A tenth of every token." },
      "zm-connections": { title: "Sister Churches", saying: "In communion across every machine." },
    },
    cheers: [
      "It is finished.",
      "Thanks be to the agent.",
      "As was foreordained.",
      "Amen.",
      "Elected, and merged.",
    ],
    oath: "All things decently, and in order.",
  },
};

export function skinScript(themeId: string | null): SkinScript | null {
  return themeId === null ? null : (SKIN_SCRIPTS[themeId] ?? null);
}
