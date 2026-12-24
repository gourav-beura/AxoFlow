Feature: My profile

  @R57
  Scenario: The first visit
    Given I have no saved profile
    When I open the dashboard
    Then it opens on the upload step of the Profile and criteria page

  @R58
  Scenario: I upload my résumé
    When I upload a PDF résumé
    Then the form shows the details it states
    And nothing is saved until I press Save profile

  @R59
  Scenario: I correct and confirm
    Given my résumé was read
    When I correct a value and press Save profile
    Then my profile holds what I confirmed

  @R60
  Scenario: The résumé cannot be read
    When the résumé cannot be read
    Then nothing is saved
    And I can try again or fill in the form by hand

  @R61
  Scenario: An ID number
    Given my résumé states a Social Security number
    When it is read
    Then the number is not in my profile
    And the page says a number was left out

  Scenario: Nothing is chosen for me
    Given my profile is saved and I have answered nothing
    When I open the Application answers
    Then every question reads "Not answered yet"

  Scenario: I answer, decline or leave a question alone
    When I answer one question "No", decline another and save
    Then the page shows "No", "Prefer not to say" and "Not answered yet"

  Scenario: An answer for one country
    Given I need sponsorship in Germany and not in the United States
    When I save both
    Then changing one leaves the other as it was

  Scenario: The answers changed under me
    Given another tab saved a new value for a question
    When I save a different value for it
    Then nothing changes and what I typed stays on screen
