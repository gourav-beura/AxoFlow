Feature: Cold emails

  @R40 @R41
  Scenario: Draft from pasted profile text
    Given I paste the text of a person's profile
    When I ask for an email
    Then a draft is saved with only facts from my profile
    And nothing is sent
    And no page on LinkedIn is opened
