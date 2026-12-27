Feature: Finding jobs

  @R2 @R3
  Scenario: A posting that fails my criteria
    Given a new posting with an excluded word in its title
    When ingest runs
    Then the posting is not saved and is only counted
    And no model is called for it

  @R3
  Scenario: The same job under two links
    Given I already applied to a job
    When the same job is found under another URL
    Then no second record is created

  @R4
  Scenario: Not enough jobs for the day
    Given the daily target is 50
    And fewer than 50 jobs can still be applied to today
    Then the dashboard says how many are short and which sources gave few

  @R2 @R3
  Scenario: A found job follows its board
    Given a job was found on a company board
    When a later full read of that board no longer lists it
    Then it leaves my board
    And its record is kept

  @R2
  Scenario: A job in several places
    Given I want jobs in Austin, TX
    When a posting is in Austin and in Belgrade
    Then it is found, and it shows Austin first

  @R2
  Scenario: A job whose board states its places
    Given I want jobs in California
    When a company board lists a job in "San Francisco" and gives its state as California
    Then it is found, and it shows "San Francisco, CA"

  @R2
  Scenario: A remote job
    Given a company board marks a job as remote
    When the job is found
    Then its card says it is remote

  @R2
  Scenario: A job somewhere I did not ask for
    Given I want jobs in Austin, TX
    When a company board lists a job only in Belgrade
    Then it is not on my board

  @R5
  Scenario: I send a link
    When I paste a job link on a supported platform
    Then the job goes to the front of the queue
    And it waits for my approval

  @R1
  Scenario: Searching on schedule
    When a scheduled search time arrives
    Then each source that is on is searched

  Scenario: Run now starts a search from Home
    Given I have saved a job title
    And no search finished in the last 30 minutes, and none is due in the next 20 minutes
    When I press "Run now" on Home
    Then one search of every company board starts, the same as the scheduled one
    And Home says "Searching…" until it has finished, even if I leave the page and come back
    And then it says how many new jobs matched me

  Scenario: Run now waits between searches
    Given a search finished less than 30 minutes ago
    When I look at Home
    Then "Run now" is off and says when I can search again
    And a press sent anyway starts nothing

  @R1
  Scenario: Web search is limited
    Given web search already ran today
    When a later search time arrives
    Then the company feeds are searched
    And no web search is made

  @R37
  Scenario: I turn a source off
    Given a source is off
    When the next search runs
    Then that source is skipped

  @R6
  Scenario: Reading a job description
    Given a job was found by a search
    When I open its description
    Then I see the full text saved from the posting
    And any markup in it is not run

  @R54
  Scenario: A run that did not happen
    Given a source had a scheduled run while the ZBook was off
    When I look at search coverage for that day
    Then that run is shown as missed

  Scenario: Found jobs are scored and the best matches come first
    Given a candidate with saved job titles and a saved profile
    When found jobs have been scored
    Then Home lists the best matches first with a short reason
    And no job changes stage

  Scenario: Scoring never passes the daily limit
    Given 1 US dollar of scoring is committed today
    When more found jobs wait
    Then nothing more is sent until the next day
    And Home says when scoring goes on
