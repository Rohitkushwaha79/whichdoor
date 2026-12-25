import type { Blocker } from "../types.ts";
import { hasSkills } from "./count-doors.ts";

/**
 * Common tools, by the name postings use. The list only decides what to ask the AI about, never a verdict,
 * so a tool that is missing here costs one question and not a wrong answer.
 */
const TOOLS = [
  "SQL", "NoSQL", "MySQL", "PostgreSQL", "MongoDB", "Oracle", "PL/SQL", "Snowflake", "BigQuery", "Redshift", "Databricks", "Hadoop", "Spark", "PySpark", "Kafka", "Airflow", "dbt",
  "Python", "R", "Java", "JavaScript", "TypeScript", "C++", "C#", "Go", "Rust", "Scala", "PHP", "Ruby", "Kotlin", "Swift", "MATLAB", "SAS", "SPSS", "VBA",
  "Tableau", "Power BI", "Looker", "Metabase", "Qlik", "Alteryx", "SAP", "Salesforce", "HubSpot", "Tally", "Jira", "Figma", "Photoshop", "Google Analytics",
  "AWS", "Azure", "GCP", "Docker", "Kubernetes", "Terraform", "Jenkins", "Git", "Linux", "Unix",
  "React", "Angular", "Vue", "Node.js", "Django", "Flask", "FastAPI", "Spring",
  "PyTorch", "TensorFlow", "Keras", "scikit-learn", "OpenCV", "Pandas", "NumPy", "Hugging Face", "LangChain", "LlamaIndex",
];

const patterns = TOOLS.map((tool) => {
  const name = tool.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&").replace(/ /g, "\\s?");
  // "Go" is also a verb, so it counts only inside a list, such as "Rust, Go or Python".
  if (tool === "Go") return { tool, pattern: /\bGolang\b|(?<=[,/(]\s?|\b(?:or|and) )Go(?=\s?[,/)]| or\b| and\b|\.?$)/m };
  return { tool, pattern: new RegExp(`(?<![\\w+#&/.-])${name}(?![\\w+#&-])`, tool === "R" ? "" : "i") };
});

/** Tools named in the lines the AI quoted, that it did not list and the user does not have. */
export function unlistedTools(requirements: Blocker[], skills: string[]): string[] {
  const lines = requirements.map(({ quote }) => quote).join("\n");
  const listed = requirements.map(({ needs }) => needs).join("\n");
  return patterns.filter(({ tool, pattern }) => pattern.test(lines) && !pattern.test(listed) && !hasSkills(tool, skills)).map(({ tool }) => tool);
}
