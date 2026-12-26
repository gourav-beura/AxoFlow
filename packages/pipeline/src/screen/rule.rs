//! The rules that can stop a job. Each screen result names the rule that stopped it, and a restored job
//! remembers the rules it was restored past, so it is not stopped by them again.

/// One of the eight rules: the six hard filters, the model-free pre-score and the Scout's verdict.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Rule {
    Company,
    Title,
    Location,
    Age,
    Sponsorship,
    Experience,
    PreScore,
    Scout,
}

impl Rule {
    /// Every rule, in the order the screen applies them.
    pub const ALL: [Rule; 8] = [
        Rule::Company,
        Rule::Title,
        Rule::Location,
        Rule::Age,
        Rule::Sponsorship,
        Rule::Experience,
        Rule::PreScore,
        Rule::Scout,
    ];

    /// The name stored in the database.
    pub fn as_str(self) -> &'static str {
        match self {
            Rule::Company => "company",
            Rule::Title => "title",
            Rule::Location => "location",
            Rule::Age => "age",
            Rule::Sponsorship => "sponsorship",
            Rule::Experience => "experience",
            Rule::PreScore => "prescore",
            Rule::Scout => "scout",
        }
    }

    /// The rule with this stored name, or None for a name the code does not know.
    pub fn from_name(name: &str) -> Option<Rule> {
        Rule::ALL.into_iter().find(|rule| rule.as_str() == name)
    }
}
