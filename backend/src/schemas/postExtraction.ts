import { z } from "zod";

export const PostCategoryEnum = z.enum([
  "hiring",
  "funding",
  "partnership_or_launch",
  "agency_or_sales_lead",
  "event",
  "thought_leadership",
  "achievement",
  "other",
]);

export const ExtractedUrlSchema = z.object({
  url: z.string(),
  label: z.string().nullable().default(null),
});

export const OrganizationEntitySchema = z.object({
  name: z.string(),
  website: z.string().nullable().default(null),
  industry: z.string().nullable().default(null),
  description: z.string().nullable().default(null),
  role_in_post: z.string().nullable().default(null),
});

export const PersonEntitySchema = z.object({
  name: z.string(),
  role_or_title: z.string().nullable().default(null),
  organization: z.string().nullable().default(null),
  linkedin_url: z.string().nullable().default(null),
  email: z.string().nullable().default(null),
  phone: z.string().nullable().default(null),
});

export const JobOpeningSchema = z.object({
  role_title: z.string(),
  department: z.string().nullable().default(null),
  experience_required: z.string().nullable().default(null),
  compensation: z.string().nullable().default(null),
  employment_type: z.string().nullable().default(null),
  work_mode: z.string().nullable().default(null),
  location: z.string().nullable().default(null),
  skills: z.array(z.string()).default([]),
  qualifications: z.array(z.string()).default([]),
  application_instructions: z.string().nullable().default(null),
  deadline: z.string().nullable().default(null),
});

export const FundingDetailsSchema = z.object({
  round_type: z.string().nullable().default(null),
  amount_raised: z.string().nullable().default(null),
  currency: z.string().nullable().default(null),
  valuation: z.string().nullable().default(null),
  investors: z.array(z.string()).default([]),
  use_of_funds: z.string().nullable().default(null),
});

export const EventDetailsSchema = z.object({
  event_name: z.string().nullable().default(null),
  date_time: z.string().nullable().default(null),
  venue_or_platform: z.string().nullable().default(null),
  speakers: z.array(z.string()).default([]),
  registration_url: z.string().nullable().default(null),
  ticket_info: z.string().nullable().default(null),
});

export const LeadOrOfferDetailsSchema = z.object({
  offering_or_need: z.string().nullable().default(null),
  target_audience: z.string().nullable().default(null),
  budget_or_pricing: z.string().nullable().default(null),
  cta: z.string().nullable().default(null),
});

export const KeyValueDetailSchema = z.object({
  key: z.string(),
  value: z.string(),
});

/**
 * Comprehensive schema capturing ALL details present in a LinkedIn post (caption + image flyers/slides).
 */
export const PostExtractionSchema = z.object({
  primary_category: PostCategoryEnum,
  categories: z.array(PostCategoryEnum).default([]),
  matches_requested_focus: z.boolean().default(true),
  focus_match_reason: z.string().nullable().default(null),
  confidence: z.number().min(0).max(1),
  language: z.string().default("en"),
  title: z.string(),
  summary: z.string(),
  flyer_ocr_text: z.string().nullable().default(null),
  key_points: z.array(z.string()).default([]),
  organizations: z.array(OrganizationEntitySchema).default([]),
  people: z.array(PersonEntitySchema).default([]),
  emails: z.array(z.string()).default([]),
  phones: z.array(z.string()).default([]),
  urls: z.array(ExtractedUrlSchema).default([]),
  locations: z.array(z.string()).default([]),
  inferred_country_code: z.string().nullable().default(null),
  job_openings: z.array(JobOpeningSchema).default([]),
  funding_details: FundingDetailsSchema.nullable().default(null),
  event_details: EventDetailsSchema.nullable().default(null),
  lead_or_offer_details: LeadOrOfferDetailsSchema.nullable().default(null),
  skills_and_technologies: z.array(z.string()).default([]),
  hashtags: z.array(z.string()).default([]),
  dates_and_deadlines: z.array(z.string()).default([]),
  extra_details: z.array(KeyValueDetailSchema).default([]),
});

export type PostExtraction = z.infer<typeof PostExtractionSchema>;
export type PostCategory = z.infer<typeof PostCategoryEnum>;

const nullableString = (description: string) => ({
  type: ["string", "null"],
  description,
});

const stringArray = (description: string) => ({
  type: "array",
  items: { type: "string" },
  description,
});

const CATEGORY_ENUM = [
  "hiring",
  "funding",
  "partnership_or_launch",
  "agency_or_sales_lead",
  "event",
  "thought_leadership",
  "achievement",
  "other",
];

/**
 * Explicit JSON Schema passed to Gemini Interactions API response_format.
 */
export const POST_EXTRACTION_JSON_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    primary_category: {
      type: "string",
      enum: CATEGORY_ENUM,
      description: "Primary classification of the post.",
    },
    categories: {
      type: "array",
      items: { type: "string", enum: CATEGORY_ENUM },
      description: "All applicable categories (e.g. both funding and hiring).",
    },
    matches_requested_focus: {
      type: "boolean",
      description:
        "True if the post matches the user's requested focus filter, or true when focus is 'all'.",
    },
    focus_match_reason: nullableString(
      "Brief explanation of why the post matches or does not match the requested focus."
    ),
    confidence: {
      type: "number",
      description: "Confidence score between 0.0 and 1.0.",
    },
    language: {
      type: "string",
      description: "ISO 639-1 language code of the post, e.g. 'en'.",
    },
    title: {
      type: "string",
      description: "Concise headline summarizing the post.",
    },
    summary: {
      type: "string",
      description: "Complete 2-4 sentence summary capturing all essential details.",
    },
    flyer_ocr_text: nullableString(
      "Full verbatim text transcribed from any attached image flyers, banners, or slides. Null if no images contain text."
    ),
    key_points: stringArray("Key facts, requirements, perks, or takeaways from text and images."),
    organizations: {
      type: "array",
      description: "Companies, startups, investors, or organizations mentioned.",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          website: nullableString("Website URL or domain if mentioned."),
          industry: nullableString("Industry or sector if mentioned or clear."),
          description: nullableString("Short description of the organization from the post."),
          role_in_post: nullableString("e.g. hiring_company, startup, investor, host, agency."),
        },
        required: ["name"],
      },
    },
    people: {
      type: "array",
      description: "Named individuals (recruiters, founders, speakers, POCs).",
      items: {
        type: "object",
        properties: {
          name: { type: "string" },
          role_or_title: nullableString("Job title or role."),
          organization: nullableString("Associated organization."),
          linkedin_url: nullableString("LinkedIn profile URL if shown."),
          email: nullableString("Email belonging to this person if shown."),
          phone: nullableString("Phone number belonging to this person if shown."),
        },
        required: ["name"],
      },
    },
    emails: stringArray("All email addresses found in post text or images."),
    phones: stringArray("All phone/WhatsApp numbers found in post text or images."),
    urls: {
      type: "array",
      description: "All links/URLs mentioned (application links, forms, websites, registration).",
      items: {
        type: "object",
        properties: {
          url: { type: "string" },
          label: nullableString("What the URL points to, e.g. apply_form, company_site."),
        },
        required: ["url"],
      },
    },
    locations: stringArray("Cities, states, countries, or 'Remote'/'Hybrid' mentioned."),
    inferred_country_code: nullableString(
      "2-letter ISO country code inferred from location/currency/phone context (e.g. IN, US, GB, AE)."
    ),
    job_openings: {
      type: "array",
      description: "Detailed breakdown of each job/internship opening if post is hiring.",
      items: {
        type: "object",
        properties: {
          role_title: { type: "string" },
          department: nullableString("Department or team."),
          experience_required: nullableString("Years or seniority level required."),
          compensation: nullableString("Salary, CTC, stipend, or equity details."),
          employment_type: nullableString("Full-time, Internship, Contract, Part-time, etc."),
          work_mode: nullableString("Remote, Hybrid, On-site."),
          location: nullableString("Role location."),
          skills: stringArray("Required or preferred skills."),
          qualifications: stringArray("Degrees, certifications, or eligibility notes."),
          application_instructions: nullableString("How to apply (email subject, form, DM, etc.)."),
          deadline: nullableString("Application deadline if mentioned."),
        },
        required: ["role_title"],
      },
    },
    funding_details: {
      type: ["object", "null"],
      description: "Populated when post announces funding, investment, or acquisition.",
      properties: {
        round_type: nullableString("Pre-seed, Seed, Series A, Grant, etc."),
        amount_raised: nullableString("Numeric amount or formatted figure."),
        currency: nullableString("USD, INR, EUR, etc."),
        valuation: nullableString("Valuation if mentioned."),
        investors: stringArray("Lead and participating investors."),
        use_of_funds: nullableString("Stated purpose of the raise."),
      },
    },
    event_details: {
      type: ["object", "null"],
      description: "Populated when post announces a webinar, hackathon, conference, or meetup.",
      properties: {
        event_name: nullableString("Event title."),
        date_time: nullableString("Date, time, and timezone."),
        venue_or_platform: nullableString("Venue address or Zoom/LinkedIn Live/etc."),
        speakers: stringArray("Speakers or panelists."),
        registration_url: nullableString("Registration link."),
        ticket_info: nullableString("Free, paid, invite-only, etc."),
      },
    },
    lead_or_offer_details: {
      type: ["object", "null"],
      description: "Populated for sales leads, RFP/freelance needs, agency offers, or partnerships.",
      properties: {
        offering_or_need: nullableString("What is being offered or requested."),
        target_audience: nullableString("Ideal customer or partner profile."),
        budget_or_pricing: nullableString("Pricing, retainer, or budget."),
        cta: nullableString("Call to action."),
      },
    },
    skills_and_technologies: stringArray("Skills, frameworks, tools, or domain tags."),
    hashtags: stringArray("Hashtags present in the post."),
    dates_and_deadlines: stringArray("Any dates, deadlines, cohorts, or timelines mentioned."),
    extra_details: {
      type: "array",
      description:
        "Catch-all key/value pairs for any other notable details (e.g. batch size, booth #, promo code, perks, notice period) so nothing is lost.",
      items: {
        type: "object",
        properties: {
          key: { type: "string" },
          value: { type: "string" },
        },
        required: ["key", "value"],
      },
    },
  },
  required: [
    "primary_category",
    "categories",
    "matches_requested_focus",
    "confidence",
    "language",
    "title",
    "summary",
    "key_points",
    "organizations",
    "people",
    "emails",
    "phones",
    "urls",
    "locations",
    "job_openings",
    "skills_and_technologies",
    "hashtags",
    "dates_and_deadlines",
    "extra_details",
  ],
};
